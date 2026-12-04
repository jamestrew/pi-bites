import type { TSchema } from "typebox";
import { Value } from "typebox/value";
import type {
  ExtensionAPI,
  ExtensionContext,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { BashGateController } from "../bash-gate/index.js";
import { createExecCommandTool } from "./exec/command-tool.js";
import { createWriteStdinTool } from "./exec/write-stdin-tool.js";
import { createExecSessionManager } from "./exec/session-manager.js";
import { observeScripts } from "./script-observations.js";
import { managedSkillSection } from "./skill-prompt.js";
import { createViewImageTool } from "./view-image/tool.js";
import { createWebRunTool, isWebRunAvailable, renderCitationMarkers } from "./web-run/tool.js";

const SHELL_TOOLS = ["bash", "powershell", "exec_command", "write_stdin"];
const MANAGED_DEFAULTS = ["codemode", "exec_command", "write_stdin", "web_run", "view_image"];
type ExplicitTools = readonly string[] | "sdk-ceiling";

function isHistorical(ctx: ExtensionContext) {
  // A manual ! command can precede the first model turn and has no model tool selection.
  return ctx.sessionManager
    .getEntries()
    .some(
      (entry) =>
        (entry.type === "message" &&
          entry.message.role !== "system" &&
          entry.message.role !== "bashExecution") ||
        (entry.type === "custom" && entry.customType === "pi-bites:codex-tool-selection"),
    );
}

function restrictUnknownShellSelection(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  explicitTools?: ExplicitTools,
) {
  // A native allowlist is itself an explicit grant, but a CLI +name changes only that name.
  if (explicitTools === "sdk-ceiling" || explicitTools?.some((name) => !/^[+-]/.test(name))) return;
  const nativeLoadout = ctx.sessionManager
    .getBranch()
    .some(
      (entry) =>
        entry.type === "message" &&
        entry.message.role === "system" &&
        (entry.message.toolsAdded !== undefined || entry.message.toolsRemoved !== undefined),
    );
  if (nativeLoadout) return;
  if (!isHistorical(ctx)) return;

  // No legacy payload is interpreted. A subsequent native selection can grant the tools.
  const active = pi.getActiveTools();
  const safe = active.filter(
    (name) => !SHELL_TOOLS.includes(name) || explicitTools?.includes(`+${name}`),
  );
  if (safe.length !== active.length) pi.setActiveTools(safe);
}

/** Ordinary tools with optional defaults for fresh, unrestricted parent sessions. */
export default function registerManagedTools(
  pi: ExtensionAPI,
  gate?: BashGateController,
  explicitTools?: ExplicitTools,
  { useDefaults = false } = {},
): void {
  gate?.manageExecCommand();
  const sessions = createExecSessionManager();
  const scripts = observeScripts(pi, (id) => sessions.terminateSession(id));
  const web = createWebRunTool();
  let owner = new AbortController();
  let model: ExtensionContext["model"];
  const selected = (name: string) => pi.getActiveTools().includes(name);

  function register<P extends TSchema, D, S>(
    tool: ToolDefinition<P, D, S>,
    available?: (model: ExtensionContext["model"]) => boolean,
  ) {
    const parameters = { ...tool.parameters, additionalProperties: false };
    const definition: ToolDefinition<P, D, S> = {
      ...tool,
      parameters,
      exposure: "direct",
      defaultActive: false,
      async execute(id, params, signal, update, ctx) {
        const lifetime = signal ? AbortSignal.any([owner.signal, signal]) : owner.signal;
        lifetime.throwIfAborted();
        if (!selected(tool.name) || available?.(ctx.model) === false)
          throw new Error(`${tool.name} is unavailable or unselected`);
        if (!Value.Check(parameters, params)) throw new Error(`Invalid ${tool.name} arguments`);
        const result = await tool.execute(id, params, lifetime, update, ctx);
        lifetime.throwIfAborted();
        if (!selected(tool.name) || available?.(model) === false)
          throw new Error(`${tool.name} is unavailable or unselected`);
        return result;
      },
    };
    pi.registerTool(definition);

    let exposed = true;
    let suspended = false;
    return {
      resetSelection() {
        suspended = false;
      },
      restrict(active: Set<string>) {
        const eligible = available?.(model) ?? true;
        if (eligible === exposed) return false;
        exposed = eligible;
        if (!eligible) suspended = active.delete(tool.name);
        else if (suspended) {
          active.add(tool.name);
          suspended = false;
        }
        pi.registerTool({ ...definition, exposure: eligible ? "direct" : "hidden" });
        return true;
      },
    };
  }

  register(
    createExecCommandTool(sessions, {
      ...(gate ? { gate } : {}),
      isSelected: () => selected("exec_command"),
      observeLaunch: scripts.launch,
    }),
  );
  register(createWriteStdinTool(sessions));
  const modelTools = [
    register(web, isWebRunAvailable),
    register(createViewImageTool(), (model) => model?.input.includes("image") === true),
  ];

  function syncModel(next: typeof model, newSelection = false) {
    if (next?.id !== model?.id || next?.provider !== model?.provider || next?.api !== model?.api) {
      web.resetNavigationState();
    }
    model = next;
    const active = new Set(pi.getActiveTools());
    let changed = false;
    for (const tool of modelTools) {
      // Pi 1.4 cannot keep a hidden tool selected across branch/runner changes.
      if (newSelection) tool.resetSelection();
      if (tool.restrict(active)) changed = true;
    }
    if (!changed) return;
    // Refreshing SDK registrations can reactivate unrelated allowlisted tools.
    const current = pi.getActiveTools();
    if (current.length !== active.size || current.some((name) => !active.has(name))) {
      pi.setActiveTools([...active]);
    }
  }
  async function retire(close = false) {
    owner.abort(new Error("Managed-tool session retired"));
    owner = new AbortController();
    scripts.clear();
    web.resetNavigationState();
    await (close ? sessions.shutdown() : sessions.clear());
  }

  // Legacy markers carry no account identity and must never resolve using live state.
  pi.registerMarkdownTransformer((markdown, ctx) =>
    ctx.messageType === "assistant" ? renderCitationMarkers(markdown) : markdown,
  );
  pi.on("session_start", async (event, ctx) => {
    if (
      useDefaults &&
      (event.reason === "startup" || event.reason === "new") &&
      pi.getSettings().defaultTools === undefined &&
      !isHistorical(ctx) &&
      !ctx.sessionManager
        .getBranch()
        .some((entry) => entry.type === "message" && entry.message.role === "system")
    ) {
      const registered = new Set(pi.getAllTools().map((tool) => tool.name));
      if (MANAGED_DEFAULTS.slice(0, 3).every((name) => registered.has(name))) {
        const active = pi.getActiveTools().filter((name) => name !== "read" && name !== "bash");
        pi.setActiveTools([...new Set([...active, ...MANAGED_DEFAULTS])]);
      }
    }
    restrictUnknownShellSelection(pi, ctx, explicitTools);
    syncModel(ctx.model, true);
    await retire();
  });
  pi.on("session_tree", async (_event, ctx) => {
    restrictUnknownShellSelection(pi, ctx, explicitTools);
    syncModel(ctx.model, true);
    await retire();
  });
  pi.on("model_select", (_event, ctx) => syncModel(ctx.model));
  // Pi suppresses model_select for capability changes to the same provider/model ID.
  pi.on("before_agent_start", (event, ctx) => {
    syncModel(ctx.model);
    const options = event.systemPromptOptions;
    const skills = managedSkillSection(options);
    if (skills) options.sections.skills = skills;
  });
  pi.on("session_shutdown", () => retire(true));
}
