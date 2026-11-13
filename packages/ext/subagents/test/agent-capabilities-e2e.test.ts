import { execFileSync } from "node:child_process";
/** Ref #306: a parent's Code Mode projection is not its delegation permission set. */
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createAssistantMessageEventStream,
  getCurrentTools,
  type AssistantMessage,
  type StreamFunction,
} from "@earendil-works/pi-ai";
import { registerFauxProvider } from "@earendil-works/pi-ai/compat";
import { createEventBus, type AgentSession } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAdapterToolState,
  getDelegationTools,
  NESTED_TOOLS,
  reconcileTools,
} from "../../codex-adapter/activation.js";
import { openAgentSession } from "../agent-runner.js";
import { onSubagentApprovalRequest } from "../../bash-gate/events.js";
import { EXTENSION_NAMES } from "../../config.js";
import { shutdownAgentSession } from "../agent-session-shutdown.js";
import { setup as setupParent, textOf } from "../../codex-adapter/test/native-session.js";

vi.setConfig({ testTimeout: 30_000 });

const CORE = ["read", "bash", "edit", "write"];
const INITIAL = [...CORE, ...NESTED_TOOLS, "codemode"];

describe("delegated Code Mode capabilities (real embedded child)", () => {
  let cwd: string;
  let faux: ReturnType<typeof registerFauxProvider>;
  let child: AgentSession | undefined;
  let declarations: string[];

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "agent-capabilities-e2e-"));
    // Children read settings from the agent dir, not the developer's global config.
    vi.stubEnv("PI_CODING_AGENT_DIR", join(cwd, "agent"));
    declarations = [];
    faux = registerFauxProvider({
      provider: "faux",
      models: [
        { id: "gpt-6.1-sol", contextWindow: 200_000 },
        { id: "gpt-6", contextWindow: 200_000 },
        { id: "faux-1", contextWindow: 200_000 },
      ],
    });
  });

  afterEach(async () => {
    try {
      if (child) await shutdownAgentSession(child);
    } finally {
      child = undefined;
      vi.unstubAllEnvs();
      faux.unregister();
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  async function open(modelId = "gpt-6.1-sol", allowedTools?: string[], extra = {}) {
    const parentModel = faux.getModel("gpt-6.1-sol")!;
    child = await openAgentSession(
      {
        cwd,
        sessionId: "parent",
        systemPrompt: "PARENT",
        model: parentModel,
        availableModels: [parentModel, faux.getModel("faux-1")!],
        providers: [
          [
            "faux",
            {
              api: "openai-responses",
              apiKey: "fixture-only",
              baseUrl: "http://localhost",
              models: ["gpt-6.1-sol", "gpt-6", "faux-1"].map((id) => ({
                id,
                name: id,
                reasoning: false,
                input: ["text", "image"],
                contextWindow: 200_000,
                maxTokens: 128,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              })),
            },
          ],
        ],
      },
      "worker",
      {
        pi: {
          exec: async () => ({ code: 1, stdout: "", stderr: "" }),
          events: createEventBus(),
        } as unknown as Parameters<typeof openAgentSession>[2]["pi"],
        agentId: "capabilities-e2e",
        model: faux.getModel(modelId)!,
        allowedTools,
        ...extra,
      },
    );
    return child;
  }

  function configure(disable: string[] = [], rules: unknown[] = []) {
    mkdirSync(join(cwd, ".pi"), { recursive: true });
    writeFileSync(
      join(cwd, ".pi", "pi-bites.json"),
      JSON.stringify({
        disable: [
          ...EXTENSION_NAMES.filter((name) => !["codexAdapter", "bashGate"].includes(name)),
          ...disable,
        ],
        bashGate: { rules },
      }),
    );
  }

  async function call(name: string, args: import("@earendil-works/pi-ai").JsonObject) {
    const session = child!;
    const id = crypto.randomUUID();
    let turns = 0;
    session.agent.streamFunction = (model, context) => {
      declarations = getCurrentTools(context.messages).map((tool) => tool.name);
      return response(
        model,
        turns++ === 0
          ? [{ type: "toolCall", id, name, arguments: args }]
          : [{ type: "text", text: "done" }],
      );
    };
    await session.prompt("run");
    const result = session.messages.find((m) => m.role === "toolResult" && m.toolCallId === id);
    expect(result).toBeDefined();
    if (!result || result.role !== "toolResult") throw new Error("Missing tool result");
    return {
      ...result,
      text: result.content
        .filter((c) => c.type === "text")
        .map((c) => c.text)
        .join("\n"),
    };
  }
  const run = (code: string) => call("codemode", { code });

  it.each([
    { modelId: "gpt-6", omitted: [] },
    { modelId: "faux-1", omitted: [] },
    { modelId: "gpt-6", omitted: ["edit", "write"] },
    { modelId: "faux-1", omitted: ["edit", "write"] },
    { modelId: "gpt-6", omitted: ["apply_patch"] },
    { modelId: "faux-1", omitted: ["apply_patch"] },
  ])("initializes $modelId with parent restrictions $omitted", async ({ modelId, omitted }) => {
    const initial = INITIAL.filter((name) => !omitted.includes(name));
    const state = createAdapterToolState();
    const projected = reconcileTools(initial, true, state);
    expect(projected).toContain("codemode");
    expect(projected).not.toContain("read");
    expect(projected).not.toContain("bash");

    const allowedTools = getDelegationTools(projected, state);
    const onToolActivity = vi.fn();
    await open(modelId, allowedTools, { onToolActivity });

    expect(onToolActivity).not.toHaveBeenCalled();
    expect(child!.model?.id).toBe(modelId);
    expect(child!.messages).toEqual([]); // Initialization only: no prompt or provider request.
    const active = child!.getActiveToolNames();
    expect(active).not.toContain("MessageAgent");
    expect(active).not.toContain("spawn_agent");
    expect(active).not.toContain("wait_agent");
    for (const name of omitted) {
      expect(allowedTools).not.toContain(name);
      expect(active).not.toContain(name);
    }

    if (modelId === "gpt-6") {
      expect(active).toEqual(expect.arrayContaining(["codemode"]));
      expect(active).not.toContain("bash");
      const description = child!.agent.state.tools.find((t) => t.name === "codemode")!.description;
      // Pi prepares model-facing declarations from the callable registry.
      // web_run also requires provider credentials, intentionally absent here.
      for (const name of ["exec_command", "write_stdin", "view_image"])
        expect(description).toContain(name);
      if (omitted.length === 0) expect(description).toContain("apply_patch");
      else expect(description).not.toContain("apply_patch");
      if (omitted.includes("apply_patch"))
        expect(active).toEqual(expect.arrayContaining(["edit", "write"]));
    } else {
      expect(active).toEqual(
        expect.arrayContaining(CORE.filter((name) => !omitted.includes(name))),
      );
      expect(active).not.toContain("exec");
      expect(active).not.toContain("wait");
      expect(active).toContain("codemode");
      const result = await run("text(await tools.bash({command:'printf native-child'}));");
      expect(result.isError, result.text).toBe(false);
      expect(result.text).toContain("native-child");
      for (const name of NESTED_TOOLS) expect(active).not.toContain(name);
    }
  });
  it("loads embedded SDK native factories without duplicate tool errors", async () => {
    configure();
    await open();
    expect(child!.resourceLoader.getExtensions().errors).toEqual([]);
    await child!.reload();
    expect(child!.resourceLoader.getExtensions().errors).toEqual([]);
  });

  it.each([
    { model: "faux-1", disable: [] },
    { model: "gpt-6.1-sol", disable: ["codexAdapter"] },
  ])(
    "respects native only mode in $model children with disabled adapters $disable",
    async ({ model, disable }) => {
      configure(disable);
      writeFileSync(
        join(cwd, ".pi", "settings.json"),
        JSON.stringify({ codemode: { mode: "only" } }),
      );
      const session = await open(model);
      const result = await run("text(await tools.bash({command:'printf native-child'}));");
      expect(result.isError, result.text).toBe(false);
      expect(result.text).toContain("native-child");
      expect(declarations).toContain("codemode");
      expect(declarations.filter((name) => CORE.includes(name))).toEqual([]);
      expect(session.getCallableToolNames()).not.toContain("exec_command");
    },
  );

  const OWNED = ["exec_command", "write_stdin", "apply_patch", "view_image"];
  const CHILD_CELLS = ["gpt-6.1-sol", "faux-1"].flatMap((model) =>
    [false, true].flatMap((adapterOff) =>
      (["fresh", "forked", "reopened"] as const).flatMap((history) =>
        (["on", "only"] as const).map((mode) => ({ model, adapterOff, history, mode })),
      ),
    ),
  );
  it.each(CHILD_CELLS)(
    "$model child (adapter off: $adapterOff, $history, codemode $mode) nests the right tools across reload",
    async ({ model, adapterOff, history, mode }) => {
      configure(adapterOff ? ["codexAdapter"] : []);
      writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify({ codemode: { mode } }));
      const entries = [selectionCheckpoint()];
      await open(model, [...INITIAL], {
        ...(history === "forked" ? { parentEntries: entries } : {}),
        ...(history === "reopened"
          ? { conversation: { sessionId: "reopened", cwd, entries } }
          : {}),
      });
      const owned = model.startsWith("gpt-") && !adapterOff;
      const nested = owned ? OWNED : CORE;
      const direct = owned || mode === "only" ? ["codemode"] : [...CORE, "codemode"];
      for (const phase of ["initial", "reloaded"]) {
        if (phase === "reloaded") await child!.reload();
        const result = await run("text(ALL_TOOLS.map(t=>t.name).join(','));");
        expect(result.isError, result.text).toBe(false);
        expect(result.text.trim().split("\n").at(-1)!.split(",").sort(), phase).toEqual(
          [...nested].sort(),
        );
        // Direct owned tools bypass Code Mode; Copilot rejects their image outputs.
        expect([...declarations].sort(), phase).toEqual([...direct].sort());
        const { errors, warnings } = child!.resourceLoader.getExtensions();
        expect({ errors, warnings }, phase).toEqual({ errors: [], warnings: [] });
      }
    },
  );

  it("shares worker admission with parents, cancels queued child scripts, and reuses capacity", async () => {
    // Keep the native default of two workers; approval promises hold them without CPU loops.
    vi.stubEnv("PI_CODEMODE_MAX_WORKERS", "2");
    const parents: Awaited<ReturnType<typeof setupParent>>[] = [];
    const choices: ReturnType<typeof Promise.withResolvers<string>>[] = [];
    const pending: Promise<unknown>[] = [];
    const pi = {
      exec: async () => ({ code: 1, stdout: "", stderr: "" }),
      events: createEventBus(),
    } as any;
    const approve = vi.fn(async () => ({
      outcome: "allow" as const,
      authorization: "human-approved" as const,
    }));
    const unsubscribe = onSubagentApprovalRequest(pi, approve);
    try {
      configure([], [{ cmd: "printf" }]);
      await open(undefined, INITIAL, { pi });
      for (let i = 0; i < 2; i++) {
        const parent = await setupParent(undefined, {
          gate: true,
          config: { bashGate: { rules: [{ cmd: "printf" }] } },
        });
        parents.push(parent);
        const choice = Promise.withResolvers<string>();
        choices.push(choice);
        parent.ui.select.mockImplementationOnce(() => choice.promise);
        pending.push(
          parent.run(
            '// @options: {"timeout_ms":10000}\ntext(await tools.exec_command({cmd:"printf parent",login:false}));',
          ),
        );
        await expect.poll(() => parent.ui.select.mock.calls.length).toBe(1);
      }

      const starts: string[] = [];
      child!.subscribe((event) => {
        if (event.type === "tool_execution_start") starts.push(event.toolName);
      });
      const cancelled = run(
        '// @options: {"timeout_ms":5000}\nawait tools.exec_command({cmd:"printf cancelled > cancelled",login:false});',
      );
      pending.push(cancelled);
      await expect.poll(() => starts.length).toBe(1);
      await child!.abort();
      const aborted = await cancelled;
      expect(aborted.isError, aborted.text).toBe(true);
      expect(aborted.text).toContain("The script did not start.");
      expect(approve).not.toHaveBeenCalled();

      const expired = await run(
        '// @options: {"timeout_ms":100}\nawait tools.exec_command({cmd:"printf expired > expired",login:false});',
      );
      expect(expired.isError, expired.text).toBe(true);
      expect(expired.text).toMatch(/timed out/i);
      expect(expired.text).toContain("The script did not start.");
      expect(approve).not.toHaveBeenCalled();

      const queued = run(
        '// @options: {"timeout_ms":5000}\ntext(await tools.exec_command({cmd:"printf child",login:false}));',
      );
      pending.push(queued);
      await expect.poll(() => starts.length).toBe(3);
      expect(approve).not.toHaveBeenCalled();
      choices[0]!.resolve("Allow once");
      const result = await queued;
      expect(result.isError, result.text).toBe(false);
      expect(result.text).toContain('"output":"child"');
      expect(approve).toHaveBeenCalledOnce();
      choices[1]!.resolve("Allow once");
      for (const result of await Promise.all(pending.slice(0, 2))) {
        expect((result as any).isError, textOf(result)).toBe(false);
      }
      expect(existsSync(join(cwd, "cancelled"))).toBe(false);
      expect(existsSync(join(cwd, "expired"))).toBe(false);
      expect((await run("text(42);")).text).toMatch(/Output:\s*42/);
    } finally {
      for (const choice of choices) choice.resolve("Deny");
      await Promise.allSettled([
        ...parents.map((parent) => parent.session.abort()),
        ...(child ? [child.abort()] : []),
      ]);
      await Promise.allSettled(pending);
      unsubscribe();
      vi.unstubAllEnvs();
    }
  });

  it("discovers and executes typed native shell values host-free, then polls a resumable shell", async () => {
    configure();
    const pi = {
      exec: async () => ({ code: 1, stdout: "", stderr: "" }),
      events: createEventBus(),
    } as any;
    const approve = vi.fn(
      async (_request: import("../../bash-gate/events.js").ApprovalRequest) => ({
        outcome: "allow" as const,
        authorization: "human-approved" as const,
      }),
    );
    const unsubscribe = onSubagentApprovalRequest(pi, approve);
    await open(undefined, [...INITIAL, "tool_search"], { pi });
    const search = await call("tool_search", { query: "exec_command", limit: 1 });
    expect(search.isError, search.text).toBe(false);
    expect(child!.getActiveToolNames()).toContain("exec_command");
    const delayed = `${execFileSync("sh", ["-c", "command -v sleep"], { encoding: "utf8" }).trim()} 0.5; printf later`;
    vi.stubEnv("PATH", "/no-code-mode-host");
    try {
      const start = await run(
        `text(await searchTools('exec_command')); text(await describeTool('exec_command')); text(await tools.exec_command({cmd:'printf allowed; exit 7',shell:'/bin/sh',login:false})); store('shell',await tools.exec_command({cmd:${JSON.stringify(delayed)},shell:'/bin/sh',login:false,yield_time_ms:250})); text(load('shell'));`,
      );
      expect(start.isError, start.text).toBe(false);
      expect(start.text).toContain('"output":"allowed"');
      expect(start.text).toContain('"exit_code":7');
      expect(start.text).toContain('"session_id"');
      const poll = await run(
        `text(await tools.write_stdin({session_id:load('shell').session_id}));`,
      );
      expect(poll.isError, poll.text).toBe(false);
      expect(poll.text).toContain('"output":"later"');
      expect(poll.text).toContain('"exit_code":0');
      expect(approve.mock.calls.map(([request]) => request.command)).toEqual([
        "printf allowed; exit 7",
        delayed,
      ]);
    } finally {
      unsubscribe();
      vi.unstubAllEnvs();
    }
  });

  it.each([
    ["read", "codemode", "tool_search"],
    [...CORE, "codemode", "tool_search", "exec_command", "write_stdin"],
  ])(
    "keeps SDK selection ceilings through recovery, discovery, search, switches and reload: %j",
    async (...allowedTools) => {
      configure();
      await open(undefined, INITIAL);
      expect((await run("text('full-access history');")).isError).toBe(false);
      const conversation = {
        sessionId: child!.sessionManager.getSessionId(),
        cwd,
        entries: structuredClone(child!.sessionManager.getEntries()),
      };
      await shutdownAgentSession(child!);
      child = undefined;
      await open(undefined, allowedTools, { conversation });
      const assertCeiling = async () => {
        const result = await run(
          `text(ALL_TOOLS.map(t=>t.name)); text(await searchTools('apply_patch web_run view_image')); text(await describeTool('apply_patch'));`,
        );
        expect(result.isError, result.text).toBe(false);
        for (const name of ["apply_patch", "web_run", "view_image"]) {
          expect(result.text).not.toContain(name);
          expect(child!.getCallableToolNames()).not.toContain(name);
        }
        expect(
          (
            await run(
              `await tools.apply_patch(${JSON.stringify("*** Begin Patch\n*** End Patch")});`,
            )
          ).isError,
        ).toBe(true);
        const search = await call("tool_search", {
          query: "apply_patch web_run view_image",
          limit: 10,
        });
        expect(search.isError, search.text).toBe(false);
        for (const name of ["apply_patch", "web_run", "view_image"])
          expect(search.text).not.toContain(name);
        if (!allowedTools.includes("bash")) {
          expect(child!.getCallableToolNames()).not.toContain("exec_command");
          expect((await run(`await tools.exec_command({cmd:'touch forbidden'});`)).isError).toBe(
            true,
          );
        }
      };
      await assertCeiling();
      await child!.setModel(faux.getModel("faux-1")!);
      expect(child!.getActiveToolNames()).toContain("codemode");
      await child!.setModel(faux.getModel("gpt-6.1-sol")!);
      await assertCeiling();
      await child!.reload();
      await assertCeiling();
      expect(child!.getToolDefinition("spawn_agent")).toBeUndefined();
    },
  );

  it("registered but inactive owned capabilities remain hidden across availability and adapter changes", async () => {
    configure();
    await open(undefined, [...INITIAL, "tool_search"]);
    await child!.setModel({ ...faux.getModel("gpt-6.1-sol")!, input: ["text"] });
    const hidden = await run(
      `text(ALL_TOOLS.map(t=>t.name)); text(await searchTools('web_run view_image'));`,
    );
    expect(hidden.isError, hidden.text).toBe(false);
    for (const name of ["web_run", "view_image"]) {
      expect(hidden.text).not.toContain(name);
      expect(child!.getToolDefinition(name)).toBeDefined();
      expect(child!.getCallableToolNames()).not.toContain(name);
    }
    const search = await call("tool_search", { query: "web_run view_image", limit: 10 });
    expect(search.isError, search.text).toBe(false);
    expect(child!.getActiveToolNames()).not.toContain("view_image");
    configure(["codexAdapter"]);
    await child!.reload();
    expect(child!.getActiveToolNames()).toEqual(expect.arrayContaining(CORE));
    expect(child!.getActiveToolNames()).toContain("codemode");
    for (const name of NESTED_TOOLS) expect(child!.getCallableToolNames()).not.toContain(name);
    expect(
      (await call("tool_search", { query: "exec_command apply_patch", limit: 10 })).text,
    ).not.toContain('"name":"exec_command"');
    await child!.setModel(faux.getModel("gpt-6.1-sol")!);
    expect(child!.getActiveToolNames()).toContain("codemode");
    expect(child!.getCallableToolNames()).not.toContain("exec_command");
  });

  it.each(["abort", "shutdown"] as const)(
    "%s invalidates late child approval and throwing stale contexts",
    async (mode) => {
      configure([], [{ cmd: "touch" }]);
      const pi = {
        exec: async () => ({ code: 1, stdout: "", stderr: "" }),
        events: createEventBus(),
      } as any;
      const choice =
        Promise.withResolvers<import("../../bash-gate/events.js").BashGateApprovalResult>();
      const approve = vi.fn(() => choice.promise);
      const unsubscribe = onSubagentApprovalRequest(pi, approve);
      await open(undefined, INITIAL, { pi });
      const oldContext = child!.extensionRunner.createContext();
      try {
        const session = child!;
        let turns = 0;
        session.agent.streamFunction = (model) =>
          turns++ === 0
            ? response(model, [
                {
                  type: "toolCall",
                  id: "blocked",
                  name: "codemode",
                  arguments: {
                    code: "await tools.exec_command({cmd:'touch forbidden',login:false});",
                  },
                },
              ])
            : response(model, [{ type: "text", text: "done" }]);
        // Shutdown may dispose the session before a cancelled tool result is persisted.
        const pending = session.prompt("run");
        await expect.poll(() => approve.mock.calls.length).toBe(1);
        if (mode === "shutdown") {
          await shutdownAgentSession(child!);
          child = undefined;
        } else {
          await child!.abort();
          await child!.reload();
        }
        await pending;
        expect(() => oldContext.cwd).toThrow();
        choice.resolve({ outcome: "allow", authorization: "human-approved" });
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(existsSync(join(cwd, "forbidden"))).toBe(false);
        if (child) expect((await run(`text('replacement');`)).text).toContain("replacement");
      } finally {
        unsubscribe();
      }
    },
  );

  it("reload retires child shells/store and recovered history never revives them", async () => {
    configure();
    const pi = {
      exec: async () => ({ code: 1, stdout: "", stderr: "" }),
      events: createEventBus(),
    } as any;
    const unsubscribe = onSubagentApprovalRequest(pi, async () => ({
      outcome: "allow",
      authorization: "human-approved",
    }));
    await open(undefined, INITIAL, { pi });
    const started = await run(
      `store('old',await tools.exec_command({cmd:'echo $$ > owned.pid; sleep 60',login:false,yield_time_ms:250}));text(load('old'));`,
    );
    expect(started.isError, started.text).toBe(false);
    const pid = Number(readFileSync(join(cwd, "owned.pid"), "utf8").trim());
    await child!.reload();
    await expect
      .poll(() => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      })
      .toBe(false);
    expect((await run(`text(load('old'));`)).text).not.toContain("session_id");
    const entries = child!.sessionManager.getEntries();
    const sessionId = child!.sessionManager.getSessionId();
    await shutdownAgentSession(child!);
    child = undefined;
    await open(undefined, INITIAL, { conversation: { sessionId, cwd, entries } });
    expect((await run(`text(load('old'));`)).text).not.toContain("session_id");
    unsubscribe();
  });

  it("adapter-disabled SDK children retain ordinary tools and native codemode", async () => {
    configure(["codexAdapter"]);
    const session = await open();
    expect(session.getActiveToolNames()).toEqual(expect.arrayContaining(CORE));
    expect(session.getActiveToolNames()).toContain("codemode");
    expect(session.getCallableToolNames()).not.toContain("exec_command");
    const native = await run("text(await tools.bash({command:'printf native-child'}));");
    expect(native.isError, native.text).toBe(false);
    expect(native.text).toContain("native-child");
  });
});

/** A parent's persisted adapter selection, inherited by forked children. */
function selectionCheckpoint() {
  return {
    type: "custom",
    customType: "pi-bites:codex-tool-selection",
    id: "parent-selection",
    parentId: null,
    timestamp: new Date(0).toISOString(),
    data: {
      version: 1,
      tools: INITIAL,
      disabledVisible: [],
      projection: { kind: "active", displaced: [], visible: ["codemode"] },
    },
  } as const;
}

function response(model: Parameters<StreamFunction>[0], content: AssistantMessage["content"]) {
  const stream = createAssistantMessageEventStream();
  const stopReason = content.some((c) => c.type === "toolCall") ? "toolUse" : "stop";
  const message: AssistantMessage = {
    role: "assistant",
    content,
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp: Date.now(),
  };
  queueMicrotask(() => {
    stream.push({ type: "done", reason: stopReason, message });
    stream.end(message);
  });
  return stream;
}
