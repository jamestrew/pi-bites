import type { TSchema, Static } from "typebox";
import { Value } from "typebox/value";
import type {
  AgentToolResult,
  AgentToolUpdateCallback,
  ExtensionAPI,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { OwnedToolDefinition, ToolExecutionContext } from "./tool-execution.js";
import type { BashGateController } from "../bash-gate/index.js";
import { snapshotNestedEvidence } from "../automode/tool-evidence.js";
import { createExecCommandTool } from "./exec/command-tool.js";
import { createWriteStdinTool } from "./exec/write-stdin-tool.js";
import { createExecSessionManager, type UnifiedExecResult } from "./exec/session-manager.js";
import { pinExecLaunch } from "./exec/launch-context.js";
import { withManagedSkills } from "./skill-prompt.js";
import { createViewImageTool } from "./view-image/tool.js";
import { createWebRunTool, isWebRunAvailable, renderCitationMarkers } from "./web-run/tool.js";

/** Ordinary tools: Pi owns selection, Code Mode, discovery, and presentation. */
export default function registerManagedTools(pi: ExtensionAPI, gate?: BashGateController): void {
  gate?.manageExecCommand();
  const sessions = createExecSessionManager();
  const exec = createExecCommandTool(sessions);
  const stdin = createWriteStdinTool(sessions);
  const web = createWebRunTool();
  const image = createViewImageTool();
  let owner = new AbortController();
  let model: ToolExecutionContext["model"];
  const scripts = new Map<
    string,
    {
      shells: Set<number>;
      evidence: Map<string, ReturnType<typeof snapshotNestedEvidence>>;
      cancel(): void;
      dispose(): void;
    }
  >();
  const parents = new Map<string, string>();
  const available = (name: string, selectedModel = model) =>
    name === "web_run"
      ? isWebRunAvailable(selectedModel)
      : name === "view_image"
        ? selectedModel?.input.includes("image") === true
        : true;
  function check(name: string, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!available(name) || !pi.getActiveTools().includes(name))
      throw new Error(`${name} is unavailable or unselected`);
  }
  const definitions: ToolDefinition[] = [];
  function register<P extends TSchema, D, S>(
    tool: OwnedToolDefinition<P, D, S>,
    run: (
      id: string,
      params: Static<P>,
      signal: AbortSignal,
      update: AgentToolUpdateCallback<D> | undefined,
      context: ToolExecutionContext,
      authorization: ReturnType<BashGateController["captureSession"]> | undefined,
    ) => Promise<AgentToolResult<D>> = tool.execute.bind(tool),
  ) {
    const definition: ToolDefinition<P, D, S> = {
      ...tool,
      parameters: { ...tool.parameters, additionalProperties: false },
      exposure: "direct",
      defaultActive: false,
      async execute(id, params, signal, update, ctx) {
        const lifetime = AbortSignal.any([owner.signal, ...(signal ? [signal] : [])]);
        if (!available(tool.name, ctx.model))
          throw new Error(`${tool.name} is unavailable on this model`);
        check(tool.name, lifetime);
        if (!Value.Check(definition.parameters, params))
          throw new Error(`Invalid ${tool.name} arguments`);
        const trusted = ctx.isProjectTrusted();
        const context = {
          cwd: ctx.cwd,
          model: ctx.model,
          modelRegistry: ctx.modelRegistry,
          isProjectTrusted: () => trusted,
        };
        const authorization = tool.name === "exec_command" ? gate?.captureSession(ctx) : undefined;
        const result = await run(id, { ...params }, lifetime, update, context, authorization);
        check(tool.name, lifetime);
        return result;
      },
    };
    definitions.push(definition as ToolDefinition);
    pi.registerTool(definition);
  }
  register(exec, async (id, params, signal, update, context, authorization) => {
    const execution = pinExecLaunch(params, context);
    const script = scripts.get(parents.get(id) ?? id);
    const remember = (result: AgentToolResult<UnifiedExecResult>) => {
      if (result.details.session_id !== undefined) script?.shells.add(result.details.session_id);
    };
    const run = async () => {
      check("exec_command", signal);
      const result = await exec.execute(
        id,
        params,
        signal,
        (value) => {
          remember(value);
          update?.(value);
        },
        context,
      );
      remember(result);
      return result;
    };
    try {
      return authorization
        ? await authorization.authorize(
            {
              toolCallId: id,
              toolName: "exec_command",
              command: params.cmd,
              execution,
              signal,
              nestedEvidence: script ? [...script.evidence.values()] : undefined,
            },
            run,
          )
        : await run();
    } finally {
      parents.delete(id);
    }
  });
  register(stdin);
  register(web);
  register(image);
  const gated = new Map<string, boolean>();
  const suspended = new Set<string>();
  function restrict() {
    const active = new Set(pi.getActiveTools());
    let changed = false;
    for (const definition of definitions) {
      const name = definition.name;
      if (name !== "web_run" && name !== "view_image") continue;
      const eligible = available(name);
      if ((gated.get(name) ?? true) === eligible) continue;
      gated.set(name, eligible);
      changed = true;
      if (eligible) {
        if (suspended.delete(name)) active.add(name);
      } else if (active.delete(name)) {
        suspended.add(name);
      }
      pi.registerTool({ ...definition, exposure: eligible ? "direct" : "hidden" });
    }
    if (changed) {
      // Refreshing SDK registrations can reselect other allowlisted tools.
      // Keep native selections intact outside these two availability gates.
      const current = pi.getActiveTools();
      if (current.length !== active.size || current.some((name) => !active.has(name))) {
        pi.setActiveTools([...active]);
      }
    }
  }
  async function retire(close = false) {
    owner.abort(new Error("Managed-tool session retired"));
    owner = new AbortController();
    for (const script of scripts.values()) script.dispose();
    scripts.clear();
    parents.clear();
    web.resetNavigationState();
    await (close ? sessions.shutdown() : sessions.clear());
  }
  // Legacy markers carry no account identity and must never resolve using live state.
  pi.registerMarkdownTransformer((markdown, ctx) =>
    ctx.messageType === "assistant" ? renderCitationMarkers(markdown) : markdown,
  );
  pi.on("tool_call", (event, ctx) => {
    const parentId = event.parentToolCallId;
    const script = scripts.get(parentId ?? "");
    if (script && parentId) {
      script.evidence.set(
        event.toolCallId,
        snapshotNestedEvidence({
          cellId: parentId,
          callId: event.toolCallId,
          name: event.toolName,
          cwd: ctx.cwd,
          input: event.input,
          state: "running",
        }),
      );
      // Match the retired trace collector's 128-call retention ceiling.
      if (script.evidence.size > 128) {
        const oldest = script.evidence.keys().next().value;
        if (oldest !== undefined) script.evidence.delete(oldest);
      }
    }
    if (event.parentToolCallId && event.toolName === "exec_command")
      parents.set(event.toolCallId, event.parentToolCallId);
    if (event.toolName !== "codemode") return;
    const shells = new Set<number>();
    const signal = ctx.signal;
    const cancel = () => {
      for (const id of shells) sessions.terminateSession(id);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    scripts.set(event.toolCallId, {
      shells,
      evidence: new Map(),
      cancel,
      dispose: () => signal?.removeEventListener("abort", cancel),
    });
  });
  pi.on("tool_execution_end", (event) => {
    const evidence = scripts.get(event.parentToolCallId ?? "")?.evidence;
    const trace = evidence?.get(event.toolCallId);
    if (trace && evidence)
      evidence.set(
        event.toolCallId,
        snapshotNestedEvidence({
          ...trace,
          cwd: typeof trace.cwd === "string" ? trace.cwd : undefined,
          state: event.isError ? "error" : "completed",
          result: event.result as AgentToolResult<unknown>,
        }),
      );
  });
  pi.on("tool_result", (event) => {
    parents.delete(event.toolCallId);
    if (event.toolName !== "codemode") return;
    const script = scripts.get(event.toolCallId);
    // Native Code Mode exposes deadlines as failed results, not outer abort signals.
    if (event.isError) script?.cancel();
    script?.dispose();
    scripts.delete(event.toolCallId);
    if (script)
      return {
        details: {
          ...(event.details && typeof event.details === "object" ? event.details : {}),
          reviewEvidence: [...script.evidence.values()],
        },
      };
  });
  pi.on("agent_end", () => {
    for (const script of scripts.values()) script.dispose();
    scripts.clear();
    parents.clear();
  });
  pi.on("session_start", async (_event, ctx) => {
    model = ctx.model;
    suspended.clear();
    restrict();
    await retire();
  });
  pi.on("session_tree", async (_event, ctx) => {
    suspended.clear();
    syncModel(ctx.model);
    await retire();
  });
  function syncModel(next: typeof model) {
    if (next?.id !== model?.id || next?.provider !== model?.provider || next?.api !== model?.api) {
      web.resetNavigationState();
    }
    model = next;
    restrict();
  }
  pi.on("model_select", (_event, ctx) => syncModel(ctx.model));
  // Pi suppresses model_select for capability changes to the same provider/model ID.
  pi.on("before_agent_start", (event, ctx) => {
    syncModel(ctx.model);
    const { systemPrompt, systemPromptOptions } = event;
    const prompt = withManagedSkills(systemPrompt, systemPromptOptions);
    if (prompt !== systemPrompt) return { systemPrompt: prompt };
  });
  pi.on("session_shutdown", () => retire(true));
}
