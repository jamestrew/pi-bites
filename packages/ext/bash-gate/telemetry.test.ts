import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBashGateHarness } from "./test/harness.js";
import type { AutoModeDecision } from "../automode/index.js";
import { readGateTelemetry } from "./telemetry.js";

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, appendFile: vi.fn(fs.appendFile) };
});

let directory: string | undefined;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "gate-telemetry-"));
  vi.stubEnv("PI_CODING_AGENT_DIR", directory);
});
afterEach(async () => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  if (directory) await rm(directory, { recursive: true, force: true });
});

test("counts a rule-cleared launch once without recording the command or its output", async () => {
  const { gate, ctx } = createBashGateHarness();
  const run = gate.captureSession(ctx as never);
  await expect(
    run.authorize(
      {
        command: "echo private-input",
        execution: { cwd: "/private-workspace" },
        toolCallId: "original-tool-id",
        toolName: "bash",
      },
      () => "private-output",
    ),
  ).resolves.toBe("private-output");
  await vi.waitFor(async () => {
    const records = await Array.fromAsync(readGateTelemetry());
    expect(records).toEqual([
      expect.objectContaining({
        type: "gate",
        route: "rule-cleared",
        outcome: "allow",
        sessionId: "test-session",
      }),
    ]);
    expect(JSON.stringify(records)).not.toMatch(/private-|original-tool-id/);
  });
});

test("keeps a denial and the human session override separate from later allowance reuse", async () => {
  const { gate, ctx, ui } = createBashGateHarness();
  ui.select.mockImplementationOnce(async () => 'Allow for session ("rm")');
  const run = gate.captureSession(ctx as never);
  for (const toolCallId of ["first", "second"]) {
    await run.authorize(
      {
        command: "rm disposable-fixture",
        execution: { cwd: "/repo" },
        toolCallId,
        toolName: "bash",
      },
      () => {},
    );
  }
  await vi.waitFor(async () => {
    const records = await Array.fromAsync(readGateTelemetry());
    expect(records).toEqual([
      expect.objectContaining({ type: "approval", verdict: "deny", response: "allow-session" }),
      expect.objectContaining({
        type: "gate",
        route: "direct",
        outcome: "allow",
        id: records[0]?.id,
      }),
      expect.objectContaining({ type: "gate", route: "allowance", outcome: "allow" }),
    ]);
  });
});

test("launches while telemetry storage is stalled and after a write fails", async () => {
  const stalled = Promise.withResolvers<void>();
  vi.mocked(appendFile).mockImplementationOnce(() => stalled.promise);
  const { gate, ctx } = createBashGateHarness();
  const run = gate.captureSession(ctx as never);
  const launch = (toolCallId: string) =>
    run.authorize(
      {
        command: "ls",
        execution: { cwd: "/repo" },
        toolCallId,
        toolName: "bash",
      },
      () => "launched",
    );
  try {
    await expect(launch("before-stall")).resolves.toBe("launched");
    await vi.waitFor(() => expect(appendFile).toHaveBeenCalled());
    await expect(launch("during-stall")).resolves.toBe("launched");
  } finally {
    stalled.reject(new Error("disk full"));
  }
  await expect(launch("after-failure")).resolves.toBe("launched");
  await vi.waitFor(async () => {
    expect(await Array.fromAsync(readGateTelemetry())).toHaveLength(2);
  });
});

test("records reviewer cancellation without a human response when a dialog never opened", async () => {
  const reviewing = Promise.withResolvers<void>();
  const response = Promise.withResolvers<AutoModeDecision>();
  const review = async () => {
    reviewing.resolve();
    return response.promise;
  };
  const { gate, ctx, ui } = createBashGateHarness([], false, { getMode: () => "auto", review });
  const abort = new AbortController();
  const launch = vi.fn();
  const authorization = gate.captureSession(ctx as never).authorize(
    {
      command: "rm disposable-fixture",
      execution: { cwd: "/repo" },
      toolCallId: "cancelled",
      toolName: "bash",
      signal: abort.signal,
    },
    launch,
  );
  await reviewing.promise;
  abort.abort();
  await expect(authorization).rejects.toThrow(/cancelled/i);
  response.resolve({
    outcome: "allow",
    risk_level: "low",
    user_authorization: "unknown",
    rationale: "test late reply",
  });
  expect(launch).not.toHaveBeenCalled();
  expect(ui.select).not.toHaveBeenCalled();
  await vi.waitFor(async () => {
    const records = await Array.fromAsync(readGateTelemetry());
    const approval = records.find((record) => record.type === "approval");
    expect(approval).toMatchObject({ verdict: "cancelled" });
    expect(approval?.response).toBeUndefined();
    expect(records).toContainEqual(expect.objectContaining({ type: "gate", outcome: "cancelled" }));
  });
});
