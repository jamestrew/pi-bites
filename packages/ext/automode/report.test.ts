import { afterEach, expect, test, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { appendLocalRecords, getUsageDir } from "../usage-files.js";
import { markUnnecessaryDenial, type GateTelemetry } from "../bash-gate/telemetry.js";
import { buildAutoModeReport } from "./report.js";

let directory: string | undefined;
afterEach(async () => {
  vi.unstubAllEnvs();
  if (directory) await rm(directory, { recursive: true, force: true });
});

test("joins persisted decisions, feedback and responses and excludes mixed sessions from session ratios", async () => {
  directory = await mkdtemp(join(tmpdir(), "automode-report-"));
  vi.stubEnv("PI_CODING_AGENT_DIR", directory);
  const sessions = join(directory, "sessions");
  const ledger = join(getUsageDir(), "bash-gate.events");
  const gate = (
    id: string,
    sessionId: string,
    route: "direct" | "rule-cleared",
    rules = "rules-a",
  ): GateTelemetry => ({
    type: "gate",
    version: 1,
    id,
    sessionId,
    route,
    rules,
    mode: "strict",
    timestamp: 100,
    outcome: route === "direct" ? "block" : "allow",
  });
  await appendLocalRecords(ledger, [
    gate("denial", "standalone", "direct"),
    {
      type: "approval",
      version: 1,
      id: "denial",
      sessionId: "standalone",
      mode: "strict",
      verdict: "deny",
      reviewMs: 50,
      returnedResponses: 2,
    },
    gate("cleared", "standalone", "rule-cleared"),
    gate("a", "mixed", "rule-cleared"),
    gate("b", "mixed", "rule-cleared", "rules-b"),
    gate("no-usage", "unknown", "direct", "rules-b"),
    {
      type: "approval",
      version: 1,
      id: "no-usage",
      sessionId: "unknown",
      mode: "strict",
      verdict: "deny",
      reviewMs: 10,
    },
  ]);
  expect(await markUnnecessaryDenial("cleared")).toBe(false);
  expect(await markUnnecessaryDenial("denial")).toBe(true);
  expect(await markUnnecessaryDenial("denial")).toBe(true);
  // A concurrent writer can append the same feedback. It is still one label.
  await appendLocalRecords(ledger, [
    { type: "unnecessary", version: 1, id: "denial", timestamp: 200 },
  ]);

  const usage = join(getUsageDir(), "automode.jsonl");
  const response = {
    type: "automode_usage",
    version: 1,
    parentSessionId: "standalone",
    provider: "provider",
    model: "served",
    timestamp: 100,
  };
  await appendLocalRecords(usage, [
    {
      ...response,
      telemetryId: "denial",
      usage: { totalTokens: 0, output: 10, reasoning: 7, cost: { total: 0 } },
    },
    {
      ...response,
      telemetryId: "denial",
      usage: {
        input: 5,
        output: 10,
        cacheRead: 20,
        cacheWrite: 2,
        reasoning: 7,
        cacheWrite1h: 1,
        cost: { total: 0.12 },
      },
    },
    { ...response, telemetryId: "no-usage" },
    { ...response, usage: { totalTokens: 11 } },
    { type: "subagent_usage", subagent: "worker", usage: { input: 100 } },
  ]);

  const standalone = join(sessions, "project", "standalone.jsonl");
  const imported = join(dirname(standalone), "imported.jsonl");
  const header = (id: string) => ({ type: "session", id, timestamp: "2026-01-01T00:00:01Z" });
  const assistant = (id: string, timestamp: string, totalTokens: number) => ({
    type: "message",
    id,
    timestamp,
    message: { role: "assistant", usage: { totalTokens, reasoning: 10, cacheRead: 5 } },
  });
  const inherited = assistant("copied", "2026-01-01T00:00:01Z", 90000);
  await appendLocalRecords(imported, [header("imported"), inherited]);
  await appendLocalRecords(standalone, [
    { ...header("standalone"), parentSession: imported },
    inherited,
    assistant("abandoned", "2026-01-01T00:00:02Z", 500),
    { type: "compaction", summary: "private-summary" },
    assistant("active", "2026-01-01T00:00:03Z", 1500),
    { type: "message", message: { role: "toolResult", usage: { totalTokens: 90000 } } },
  ]);
  await appendLocalRecords(join(sessions, "mixed.jsonl"), [
    header("mixed"),
    assistant("mixed", "2026-01-01T00:00:02Z", 90000),
  ]);

  const report = await buildAutoModeReport([sessions]);
  expect(report).toMatchObject({
    source: "daily-use",
    mixedSessions: 1,
    usageWithoutVersionOrDecision: {
      responses: 1,
      cost: { knownSubtotal: null, measured: 0 },
    },
    recentDenials: expect.arrayContaining([
      expect.objectContaining({ id: "denial", unnecessary: true, outcome: "block" }),
      expect.objectContaining({ id: "no-usage", unnecessary: false, outcome: "block" }),
    ]),
  });
  expect(report.variants.find(({ variant }) => variant.rules === "rules-a")).toMatchObject({
    gatedCalls: 3,
    sessions: 2,
    mixedSessions: 1,
    unnecessaryDenials: 1,
    unlabeledDenials: 0,
    reviewerUsage: {
      tokens: { knownSubtotal: 37, measured: 2 },
      cost: { knownSubtotal: 0.12, measured: 2 },
    },
    mainAgentUsage: { knownTokens: 2000, sessionsFound: 1, completeSessions: 1 },
    costPerSession: { denominator: 1, costPerUnit: 0.12 },
    costPer100GatedCalls: { denominator: 3, costPerUnit: 4 },
    costPerMillionMainAgentTokens: { denominator: 2000, costPerUnit: 60 },
  });
  expect(report.variants.find(({ variant }) => variant.rules === "rules-b")).toMatchObject({
    reviewerUsage: { tokens: { knownSubtotal: null, total: 1 }, cost: { knownSubtotal: null } },
    costPer100GatedCalls: { denominator: 2, costPerUnit: null },
    costPerMillionMainAgentTokens: { denominator: 0, costPerUnit: null },
  });
  expect(JSON.stringify(report)).not.toContain("private-summary");
});

test("keeps gate and reviewer metrics when a persisted session has an invalid parent path", async () => {
  directory = await mkdtemp(join(tmpdir(), "automode-report-"));
  vi.stubEnv("PI_CODING_AGENT_DIR", directory);
  const sessions = join(directory, "sessions");
  const decision = { version: 1, id: "denial", sessionId: "malformed", mode: "auto" };
  await appendLocalRecords(join(getUsageDir(), "bash-gate.events"), [
    {
      ...decision,
      type: "gate",
      timestamp: 100,
      rules: "rules",
      route: "direct",
      outcome: "block",
    },
    { ...decision, type: "approval", verdict: "deny" },
  ]);
  await appendLocalRecords(join(getUsageDir(), "automode.jsonl"), [
    {
      type: "automode_usage",
      version: 1,
      telemetryId: "denial",
      parentSessionId: "malformed",
      provider: "provider",
      model: "reviewer",
      timestamp: 100,
      usage: { totalTokens: 42 },
    },
  ]);
  await appendLocalRecords(join(sessions, "malformed.jsonl"), [
    { type: "session", id: "malformed", parentSession: 123 },
    { type: "message", message: { role: "assistant", usage: { totalTokens: 99 } } },
  ]);

  const report = await buildAutoModeReport([sessions]);
  expect(report.variants).toMatchObject([
    {
      gatedCalls: 1,
      unlabeledDenials: 1,
      reviewerUsage: { tokens: { knownSubtotal: 42, measured: 1 } },
      mainAgentUsage: { sessionsFound: 0, completeSessions: 0, knownTokens: null },
    },
  ]);
});

test("uses one YOLO variant for parent and broker bypasses within a session", async () => {
  directory = await mkdtemp(join(tmpdir(), "automode-report-"));
  vi.stubEnv("PI_CODING_AGENT_DIR", directory);
  const common = {
    type: "gate",
    version: 1,
    route: "bypass",
    timestamp: 100,
    rules: "rules",
    outcome: "allow",
  };
  await appendLocalRecords(join(getUsageDir(), "bash-gate.events"), [
    {
      ...common,
      id: "parent",
      sessionId: "root",
      mode: "yolo",
      reviewer: { prompt: "prompt", model: "provider/model", thinking: "low" },
    },
    { ...common, id: "broker", sessionId: "child", child: true, mode: "auto" },
    { type: "approval", version: 1, id: "broker", sessionId: "root", mode: "yolo" },
  ]);
  const report = await buildAutoModeReport([]);
  expect(report.mixedSessions).toBe(0);
  expect(report.variants).toEqual([
    expect.objectContaining({
      variant: { rules: "rules", mode: "yolo", reviewer: null },
      sessions: 1,
      gatedCalls: 0,
      routes: { bypass: 2 },
      costPerSession: expect.objectContaining({ denominator: 1, costPerUnit: 0 }),
    }),
  ]);
});
