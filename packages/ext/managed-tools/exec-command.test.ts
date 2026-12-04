import { createBashGateHarness } from "../bash-gate/test/harness.js";
import { mkdirSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";

import { afterEach, describe, expect, test, vi } from "vitest";
import { getShellConfig } from "@earendil-works/pi-coding-agent";

import { createExecCommandTool } from "./exec/command-tool.js";
import { pinExecLaunch, type ExecCommandInput } from "./exec/launch-context.js";
import { createPipeOutputNormalizer } from "./exec/output.js";
import { createExecSessionManager } from "./exec/session-manager.js";
import { createWriteStdinTool } from "./exec/write-stdin-tool.js";

const dirs: string[] = [];
const managers: Array<ReturnType<typeof createExecSessionManager>> = [];
const bash = getShellConfig().shell;

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-bites-exec-"));
  dirs.push(dir);
  return dir;
}

function manager(options: Parameters<typeof createExecSessionManager>[0] = {}) {
  const sessions = createExecSessionManager({
    minNonInteractiveExecYieldTimeMs: 250,
    minEmptyWriteYieldTimeMs: 250,
    maxEmptyWriteYieldTimeMs: 1_000,
    ...options,
  });
  managers.push(sessions);
  return sessions;
}

function exec(
  sessions: ReturnType<typeof manager>,
  input: ExecCommandInput,
  cwd: string,
  signal?: AbortSignal,
  update?: Parameters<ReturnType<typeof manager>["exec"]>[2],
) {
  return sessions.exec(
    pinExecLaunch(input, { cwd, isProjectTrusted: () => false }),
    signal,
    update,
  );
}

async function waitUntil(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error("condition timed out");
    await delay(10);
  }
}

function processIsRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

afterEach(async () => {
  await Promise.all(managers.splice(0).map((sessions) => sessions.shutdown()));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("exec_command and write_stdin", () => {
  test("renders one styled scanline and collapsible dim details", () => {
    const tool = createExecCommandTool({} as never);
    const theme = {
      bold: (text: string) => `<bold>${text}</bold>`,
      fg: (role: string, text: string) => `<${role}>${text}</${role}>`,
    };
    const call = tool.renderCall!({ cmd: "printf one\nprintf two" }, theme as never, {} as never)
      .render(200)
      .map((line) => line.trimEnd());
    expect(call).toEqual(["<bold>Exec</bold><accent> printf one", "printf two</accent>"]);

    const result = {
      content: [{ type: "text" as const, text: "unused structured output" }],
      details: {
        chunk_id: "abc123",
        wall_time_seconds: 1.25,
        exit_code: 0,
        output: `${Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join("\n")}\n`,
      },
    };
    const keyHint = vi.fn((_key: string, label: string) => `alt+e ${label}`);
    const collapsed = tool.renderResult!(
      result,
      { expanded: false, isPartial: false },
      theme as never,
      { state: {}, keyHint } as never,
    )
      .render(200)
      .map((line) => line.trimEnd());
    expect(collapsed[0]).toBe("");
    expect(collapsed.join("\n")).not.toContain("line 5");
    expect(collapsed.join("\n")).toContain("<dim>line 10</dim>");
    expect(collapsed.at(-3)).toBe("");
    expect(collapsed.at(-2)).toBe("<dim>Took 1.3s · ~6 input tokens</dim>");
    expect(collapsed.at(-1)).toContain("<dim>... (5 earlier lines,");
    expect(collapsed.at(-1)).toContain("alt+e to expand");
    expect(keyHint).toHaveBeenCalledWith("app.tools.expand", "to expand");
    expect(collapsed.at(-1)?.endsWith("<dim>)</dim>")).toBe(true);

    const expanded = tool.renderResult!(
      result,
      { expanded: true, isPartial: false },
      theme as never,
      { state: {} } as never,
    )
      .render(200)
      .join("\n");
    expect(expanded).toContain("<dim>line 10</dim>");
    expect(expanded).not.toContain("earlier lines");
  });

  test("renders polls with the original command, output, and final status", () => {
    const sessions = {
      getSessionCommand: () => "echo started\nsleep 5\necho finished",
    } as never;
    const tool = createWriteStdinTool(sessions);
    const theme = {
      bold: (text: string) => `<bold>${text}</bold>`,
      fg: (role: string, text: string) => `<${role}>${text}</${role}>`,
    };
    const renderCall = (chars?: string) =>
      tool.renderCall!(
        { session_id: 6, ...(chars === undefined ? {} : { chars }) },
        theme as never,
        {
          state: {},
        } as never,
      )
        .render(200)
        .map((line) => line.trimEnd());
    const pollScanline = [
      "<bold>Poll</bold><accent> echo started",
      "sleep 5",
      "echo finished</accent>",
    ];
    expect(renderCall()).toEqual(pollScanline);
    expect(renderCall("")).toEqual(pollScanline);
    expect(renderCall("\n")[0]).toBe("<bold>Input</bold><accent> echo started");

    const rendered = tool.renderResult!(
      {
        content: [{ type: "text", text: "unused" }],
        details: {
          chunk_id: "abc123",
          wall_time_seconds: 0.42,
          exit_code: 0,
          output: "\nresumed\nand finished\n",
        },
      },
      { expanded: false, isPartial: false },
      theme as never,
      { state: {}, isError: false } as never,
    )
      .render(200)
      .map((line) => line.trimEnd());
    expect(rendered).toEqual([
      "",
      "<dim>resumed</dim>",
      "<dim>and finished</dim>",
      "",
      "<dim>Took 0.4s · ~2 input tokens</dim>",
    ]);
  });

  test("renders stdin, partial, yielded, and frozen error lifecycle states within width", () => {
    const tool = createExecCommandTool({} as never);
    const theme = { bold: (text: string) => text, fg: (_role: string, text: string) => text };
    expect(
      tool.renderCall!({ cmd: "read value", stdin: true }, theme as never, { state: {} } as never)
        .render(80)
        .map((line) => line.trimEnd()),
    ).toEqual(["Exec read value (stdin)"]);

    const partial = tool.renderResult!(
      {
        content: [{ type: "text", text: "" }],
        details: {
          chunk_id: "partial",
          wall_time_seconds: 0.42,
          session_id: 123,
          output: "live",
        },
      },
      { expanded: false, isPartial: true },
      theme as never,
      { state: {}, isError: false } as never,
    )
      .render(16)
      .map((line) => line.trimEnd());
    expect(partial).toEqual(["", "live", "", "Elapsed 0.4s"]);

    const yielded = tool.renderResult!(
      {
        content: [{ type: "text", text: "" }],
        details: {
          chunk_id: "yielded",
          wall_time_seconds: 1,
          session_id: 123,
          output: "",
        },
      },
      { expanded: false, isPartial: false },
      theme as never,
      { state: {}, isError: false } as never,
    ).render(16);
    expect(yielded.join("\n")).toContain("Running in");
    expect(yielded.every((line) => stripVTControlCharacters(line).length <= 16)).toBe(true);

    const now = vi.spyOn(Date, "now").mockReturnValue(2_000);
    try {
      const state = { startedAt: 1_000 };
      const error = {
        content: [{ type: "text" as const, text: "failed\n\nCommand exited with code 9" }],
      } as never;
      const first = tool.renderResult!(
        error,
        { expanded: false, isPartial: false },
        theme as never,
        { state, isError: true } as never,
      ).render(80);
      now.mockReturnValue(5_000);
      const rerendered = tool.renderResult!(
        error,
        { expanded: true, isPartial: false },
        theme as never,
        { state, isError: true } as never,
      ).render(80);
      expect(first.at(-1)?.trimEnd()).toBe("Took 1.0s · ~9 input tokens");
      expect(rerendered.at(-1)?.trimEnd()).toBe("Took 1.0s · ~9 input tokens");
    } finally {
      now.mockRestore();
    }
  });

  test("keeps rendered exec lines within the visible width", () => {
    const tool = createExecCommandTool({} as never);
    const theme = { bold: (text: string) => text, fg: (_role: string, text: string) => text };
    const result = {
      content: [{ type: "text" as const, text: "" }],
      details: {
        chunk_id: "abc123",
        wall_time_seconds: 0,
        exit_code: 0,
        output: "a very long output line that must wrap safely ".repeat(20),
      },
    };
    const lines = [
      ...tool.renderCall!(
        { cmd: "a very long command that must wrap safely" },
        theme as never,
        {} as never,
      ).render(16),
      ...tool.renderResult!(
        result,
        { expanded: true, isPartial: false },
        theme as never,
        { state: {} } as never,
      ).render(16),
    ];
    expect(lines.every((line) => stripVTControlCharacters(line).length <= 16)).toBe(true);
    expect(stripVTControlCharacters(lines[0]!)).toHaveLength(16);
    expect(
      tool.renderResult!(
        result,
        { expanded: false, isPartial: false },
        theme as never,
        { state: {} } as never,
      ).render(16),
    ).toHaveLength(9);
  });

  test("sanitizes terminal controls in commands and output", () => {
    const tool = createExecCommandTool({} as never);
    const theme = {
      bold: (text: string) => `<bold>${text}</bold>`,
      fg: (role: string, text: string) => `<${role}>${text}</${role}>`,
    };
    const call = tool.renderCall!(
      { cmd: "printf ok\u001b]2;changed title\u0007\u0000" },
      theme as never,
      { state: {} } as never,
    )
      .render(200)
      .join("\n");
    expect(call).not.toContain("changed title");
    expect(call).not.toContain("\u0000");

    const result = {
      content: [{ type: "text" as const, text: "" }],
      details: {
        chunk_id: "abc123",
        wall_time_seconds: 0,
        exit_code: 0,
        output: "\n\u001b[31mred\u001b[0m\u0000ok\n\n",
      },
    };
    const rendered = tool.renderResult!(
      result,
      { expanded: true, isPartial: false },
      theme as never,
      { state: {} } as never,
    )
      .render(200)
      .join("\n");
    expect(rendered).toContain("<dim>redok</dim>");
    expect(rendered).not.toContain("\u001b[31m");
    expect(rendered).not.toContain("\u0000");
    expect(rendered.startsWith("\n<dim>redok</dim>")).toBe(true);
    expect(rendered.startsWith("\n\n")).toBe(false);
    expect(rendered.endsWith("\n")).toBe(false);
  });

  test("returns foreground output, status, elapsed details, and the configured shell", async () => {
    const cwd = tempDir();
    const sessions = manager();
    const tool = createExecCommandTool(sessions);
    let stale = false;
    const ctx = {
      get cwd() {
        if (stale) throw new Error("stale ctx cwd");
        return cwd;
      },
      isProjectTrusted() {
        if (stale) throw new Error("stale ctx trust");
        return true;
      },
    };

    const resultPromise = tool.execute(
      "foreground",
      {
        cmd: "printf '%s:%s:out' \"$0\" \"$PWD\"; printf ':err' >&2",
        yield_time_ms: 2_000,
        login: false,
      },
      undefined,
      undefined,
      ctx as never,
    );
    stale = true;
    const result = await resultPromise;

    expect(result.details).toMatchObject({ exit_code: 0, output: expect.stringContaining(cwd) });
    expect(result.details.output).toContain(bash);
    expect(result.details.output).toContain("out");
    expect(result.details.output).toContain("err");
    expect(result.details.wall_time_seconds).toBeGreaterThanOrEqual(0);
    expect(result.details.chunk_id).toMatch(/^[a-f0-9]{6}$/);
    expect(result.content[0]).toMatchObject({
      text: expect.stringMatching(/Process exited with code 0[\s\S]*Output:/),
    });
  });

  test("returns the exit code as a structured tool error", async () => {
    const tool = createExecCommandTool(manager());
    const result = await tool.execute(
      "failure",
      { cmd: "printf oops; exit 7", yield_time_ms: 2_000, login: false },
      undefined,
      undefined,
      { cwd: tempDir(), isProjectTrusted: () => true } as never,
    );
    expect(result).toMatchObject({
      isError: true,
      structuredContent: { exit_code: 7, output: "oops" },
    });
  });

  test("yields a background session and polls it to completion", async () => {
    const sessions = manager();
    const started = await exec(
      sessions,
      { cmd: "printf start; sleep .35; printf end", yield_time_ms: 250, login: false },
      tempDir(),
    );
    expect(started).toMatchObject({ session_id: expect.any(Number), output: "start" });

    const completed = await sessions.write({
      session_id: started.session_id!,
      yield_time_ms: 1_000,
    });
    expect(completed).toMatchObject({ exit_code: 0, output: "end" });
    expect(completed.session_id).toBeUndefined();
  });

  test("returns a polled nonzero exit as a structured tool error", async () => {
    const sessions = manager();
    const started = await exec(
      sessions,
      { cmd: "printf start; sleep .35; printf failed; exit 9", yield_time_ms: 250, login: false },
      tempDir(),
    );
    const result = await createWriteStdinTool(sessions).execute(
      "poll-failure",
      { session_id: started.session_id!, yield_time_ms: 1_000 },
      undefined,
      undefined,
      {} as never,
    );
    expect(result).toMatchObject({
      isError: true,
      structuredContent: { exit_code: 9, output: "failed" },
    });
  });

  test("honors foreground and empty-poll deadlines while output remains active", async () => {
    const sessions = manager();
    const activeCommand = "for value in 1 2 3 4 5 6; do printf $value; sleep .1; done; printf done";
    const foreground = await exec(
      sessions,
      {
        cmd: activeCommand,
        yield_time_ms: 250,
        max_yield_time_ms: 1_000,
        login: false,
      },
      tempDir(),
    );
    expect(foreground.session_id).toEqual(expect.any(Number));
    const rest = await sessions.write({ session_id: foreground.session_id!, yield_time_ms: 1000 });
    expect(rest.exit_code).toBe(0);
    expect(foreground.output + rest.output).toBe("123456done");

    const background = await exec(
      sessions,
      {
        cmd: "sleep .3; for value in 1 2 3 4 5; do printf $value; sleep .1; done; printf done",
        yield_time_ms: 250,
        max_yield_time_ms: 250,
        login: false,
      },
      tempDir(),
    );
    expect(background.session_id).toEqual(expect.any(Number));
    const completed = await sessions.write({
      session_id: background.session_id!,
      yield_time_ms: 250,
    });
    expect(completed.session_id).toBe(background.session_id);
    const restOfPoll = await sessions.write({
      session_id: background.session_id!,
      yield_time_ms: 1000,
    });
    expect(restOfPoll.exit_code).toBe(0);
    expect(background.output + completed.output + restOfPoll.output).toBe("12345done");
  });

  test("includes already-unread output in partial poll updates", async () => {
    const sessions = manager();
    const started = await exec(
      sessions,
      {
        cmd: "printf first; sleep .35; printf unread; sleep .35; printf final",
        yield_time_ms: 250,
        max_yield_time_ms: 250,
        login: false,
      },
      tempDir(),
    );
    expect(started).toMatchObject({ session_id: expect.any(Number), output: "first" });
    await delay(450);

    const updates: string[] = [];
    const completed = await sessions.write(
      { session_id: started.session_id!, yield_time_ms: 1_000 },
      undefined,
      (update) => updates.push(update.output),
    );
    expect(updates[0]).toContain("unread");
    expect(completed).toMatchObject({ exit_code: 0, output: "unreadfinal" });
  });

  test("uses opt-in pipes, treats control-C as data, and stops explicitly", async () => {
    const sessions = manager();
    const cwd = tempDir();
    const closed = await exec(sessions, { cmd: "read value || printf eof", login: false }, cwd);
    expect(closed).toMatchObject({ exit_code: 0, output: "eof" });
    const interactive = await exec(
      sessions,
      {
        cmd: "read value; printf 'got:%s' \"$value\"",
        stdin: true,
        login: false,
        yield_time_ms: 250,
      },
      cwd,
    );
    const answered = await sessions.write({
      session_id: interactive.session_id!,
      chars: "hello\n",
      yield_time_ms: 1000,
    });
    expect(answered).toMatchObject({ exit_code: 0, output: "got:hello" });
    const running = await exec(
      sessions,
      {
        cmd: 'node -e \'process.stdin.on("data", b => process.stdout.write(b.includes(3) ? "literal-control-c" : b))\'',
        stdin: true,
        login: false,
        yield_time_ms: 250,
      },
      cwd,
    );
    const ctrlC = await sessions.write({
      session_id: running.session_id!,
      chars: "\u0003",
      yield_time_ms: 250,
    });
    expect(ctrlC).toMatchObject({ session_id: running.session_id, output: "literal-control-c" });
    const stopped = await sessions.write({ session_id: running.session_id!, stop: true });
    expect(stopped.session_id).toBeUndefined();
    expect(stopped.exit_code).not.toBe(0);
    const other = manager();
    await expect(other.write({ session_id: running.session_id! })).rejects.toThrow(
      /Unknown process/,
    );
  });

  test("aborts startup and running descendant process groups", async () => {
    const cwd = tempDir();
    const pidFile = join(cwd, "child.pid");
    const sessions = manager();
    const controller = new AbortController();
    controller.abort();
    await expect(
      exec(sessions, { cmd: "echo no", login: false }, cwd, controller.signal),
    ).rejects.toThrow(/aborted/i);

    const runningController = new AbortController();
    const running = exec(
      sessions,
      {
        cmd: `sleep 60 & echo $! > ${JSON.stringify(pidFile)}; wait`,
        yield_time_ms: 5_000,
        login: false,
      },
      cwd,
      runningController.signal,
    );
    await waitUntil(() => existsSync(pidFile));
    const childPid = Number(readFileSync(pidFile, "utf8"));
    expect(processIsRunning(childPid)).toBe(true);
    runningController.abort();
    await expect(running).rejects.toThrow(/aborted/i);
    await waitUntil(() => !processIsRunning(childPid));
  });

  test("bounds output with deterministic tail and truncation metadata", async () => {
    const sessions = manager({ maxSessionBufferChars: 512 });
    const result = await exec(
      sessions,
      {
        cmd: `${JSON.stringify(process.execPath)} -e ${JSON.stringify("process.stdout.write('x'.repeat(5000) + 'TAIL')")}`,
        max_output_tokens: 64,
        yield_time_ms: 2_000,
        login: false,
      },
      tempDir(),
    );

    expect(result.exit_code).toBe(0);
    expect(result.output).toMatch(/^\[Earlier output truncated\]\n/);
    expect(result.output).toHaveLength(256);
    expect(result.output.endsWith("TAIL")).toBe(true);
    expect(result.original_token_count).toBe(1_251);
  });

  test("normalizes pipe control sequences across native chunk boundaries", () => {
    const normalizer = createPipeOutputNormalizer();
    expect(normalizer.write("line\r")).toBe("line");
    expect(normalizer.write("\n\u001B[")).toBe("\n");
    expect(normalizer.write("31mred\u001B]title")).toBe("red");
    expect(normalizer.write("\u0007tail\r")).toBe("tail");
    expect(normalizer.end()).toBe("\n");
  });

  test("accounts for output dropped by the native retention cap", async () => {
    const sessions = createExecSessionManager({
      minNonInteractiveExecYieldTimeMs: 1,
      maxSessionBufferChars: 1_024,
    });
    managers.push(sessions);
    const outputChars = 20 * 1024 * 1024 + 4;
    const result = await exec(
      sessions,
      {
        cmd: `${JSON.stringify(process.execPath)} -e ${JSON.stringify("process.stdout.write('x'.repeat(20 * 1024 * 1024) + 'TAIL')")}`,
        yield_time_ms: 5_000,
        max_output_tokens: 250,
        login: false,
      },
      tempDir(),
    );
    expect(result.exit_code).toBe(0);
    expect(result.output).toContain("[Earlier output truncated]");
    expect(result.output.endsWith("TAIL")).toBe(true);
    expect(result.original_token_count).toBe(Math.ceil(outputChars / 4));
  }, 20_000);

  test("isolates concurrent, unknown, completed, and closed sessions", async () => {
    const sessions = manager();
    const [one, two] = await Promise.all([
      exec(sessions, { cmd: "sleep .4; printf one", yield_time_ms: 250, login: false }, tempDir()),
      exec(sessions, { cmd: "sleep 60; printf two", yield_time_ms: 250, login: false }, tempDir()),
    ]);
    expect([one.session_id, two.session_id]).toEqual([expect.any(Number), expect.any(Number)]);
    expect(one.session_id).not.toBe(two.session_id);
    await expect(sessions.write({ session_id: 99, chars: "x" })).rejects.toThrow(
      /unknown process id 99/i,
    );

    const completedOne = await sessions.write({
      session_id: one.session_id!,
      yield_time_ms: 1_000,
    });
    expect(completedOne).toMatchObject({ exit_code: 0, output: "one" });
    expect(sessions.hasSession(two.session_id!)).toBe(true);
    await expect(sessions.write({ session_id: one.session_id!, chars: "x" })).rejects.toThrow(
      /already completed with exit code 0/i,
    );
    await expect(sessions.write({ session_id: one.session_id! })).rejects.toThrow(
      /already completed with exit code 0/i,
    );

    sessions.terminateSession(two.session_id!);
    const closedTwo = await sessions.write({ session_id: two.session_id!, yield_time_ms: 1_000 });
    expect(closedTwo.exit_code).not.toBe(0);
    await expect(sessions.write({ session_id: two.session_id!, chars: "x" })).rejects.toThrow(
      /already completed/i,
    );
  });

  test("shutdown terminates every owned process and is idempotent", async () => {
    const cwd = tempDir();
    const sessions = manager();
    const firstPidFile = join(cwd, "first.pid");
    const secondPidFile = join(cwd, "second.pid");
    await Promise.all([
      exec(
        sessions,
        { cmd: `echo $$ > ${JSON.stringify(firstPidFile)}; sleep 60`, yield_time_ms: 250 },
        cwd,
      ),
      exec(
        sessions,
        { cmd: `echo $$ > ${JSON.stringify(secondPidFile)}; sleep 60`, yield_time_ms: 250 },
        cwd,
      ),
    ]);
    const pidFiles = [firstPidFile, secondPidFile];
    // Exec can yield before either shell writes its PID.
    await waitUntil(() =>
      pidFiles.every((file) => statSync(file, { throwIfNoEntry: false })?.size),
    );
    const pids = pidFiles.map((file) => Number(readFileSync(file, "utf8")));
    expect(pids.every(processIsRunning)).toBe(true);

    await sessions.shutdown();
    await sessions.shutdown();
    await waitUntil(() => pids.every((pid) => !processIsRunning(pid)));
    await expect(exec(sessions, { cmd: "echo no" }, cwd)).rejects.toThrow(/shut down/i);
  });
});

test.each(["default", "absolute", "relative"])(
  "direct %s workdir reaches review and actual launch",
  async (kind) => {
    const cwd = tempDir();
    const child = join(cwd, "child");
    mkdirSync(child);
    const expected = kind === "default" ? cwd : child;
    const decision = Promise.withResolvers<{ outcome: "allow" }>();
    const review = vi.fn((_request: unknown) => decision.promise);
    const harness = createBashGateHarness([], false, {
      getMode: () => "auto" as const,
      review: review as never,
    });
    const tool = createExecCommandTool(manager(), { gate: harness.gate });
    const params = {
      cmd: "printf '%s' \"$PWD\"; touch marker",
      ...(kind !== "default" ? { workdir: kind === "absolute" ? child : "child" } : {}),
      shell: " /bin/sh ",
      login: false,
    };
    let stale = false;
    const ctx = new Proxy(
      { ...harness.ctx, cwd },
      {
        get(target, key) {
          if (stale) throw new Error(`stale context: ${String(key)}`);
          return Reflect.get(target, key);
        },
      },
    );
    const command = params.cmd;
    const pending = tool.execute("direct", params, undefined, undefined, ctx as never);
    await vi.waitFor(() => expect(review).toHaveBeenCalledOnce());
    expect(review.mock.calls[0]?.[0]).toMatchObject({
      command,
      execution: { cwd: expected, shell: "/bin/sh", argv: ["-c"], login: false, stdin: false },
    });
    stale = true;
    Object.assign(params, {
      cmd: "printf wrong",
      workdir: tempDir(),
      shell: "/does-not-exist",
      login: true,
    });
    decision.resolve({ outcome: "allow" });
    const result = await pending;
    expect(result.details.output).toBe(expected);
    expect(existsSync(join(expected, "marker"))).toBe(true);
  },
);
