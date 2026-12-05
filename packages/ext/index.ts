import registerBashGate from "./bash-gate/index.js";
import registerStatusline from "./statusline.js";
import registerFooter from "./footer/index.js";
import registerTokenCount from "./token-count/index.js";
import registerUsageDashboard from "./usage-dashboard.js";
import registerContext, { type ContextPromptPreview } from "./context.js";
import registerCustomTools from "./tools.js";
import registerFzfFileSearch from "./file-search/index.js";
import registerNotifications from "./notifications.js";
import registerAutoCompaction from "./auto-compaction.js";
import registerAutoMode from "./automode/index.js";
import registerPromptNormalization from "./prompt-normalization/index.js";
import registerSpotme from "./spotme/index.js";
import registerInlineReferences from "./inline-references/index.js";
import registerPonytail from "./ponytail/index.js";
import registerSessionTracker from "./session-tracker/index.js";
import { createSubagents } from "./subagents/index.js";
import { getActiveSubagent, getChildCollaboration } from "./subagents/subagent-context.js";
import registerView from "./view/index.js";
import registerCodexAdapter, { type CodexAdapterController } from "./codex-adapter/index.js";
import {
  parseArgs,
  type ExtensionAPI,
  type MarkdownTransformer,
} from "@earendil-works/pi-coding-agent";
import { loadConfig, type BitesConfig } from "./config.js";
import { registerBitesCommands } from "./config-ui.js";

export default async function (pi: ExtensionAPI) {
  // Pi stores one transformer per extension; our modules share this registration.
  const transformers: MarkdownTransformer[] = [];
  const registerMarkdownTransformer = pi.registerMarkdownTransformer.bind(pi);
  pi.registerMarkdownTransformer = (transformer) => {
    transformers.push(transformer);
    registerMarkdownTransformer((markdown, context) => {
      for (const transform of transformers) {
        try {
          markdown = transform(markdown, context);
        } catch {
          // Match Pi's renderer: one failing transform must not disable the others.
        }
      }
      return markdown;
    });
  };
  const configRef: { current: BitesConfig } = { current: {} };
  const isSubagent = getActiveSubagent() != null;
  const cliArgs = isSubagent ? undefined : parseArgs(process.argv.slice(2));
  const isNonInteractive = process.argv.some((arg) => arg === "--print" || arg === "-p");
  // A T3 terminal can also launch interactive Pi. The injected bridge identifies the RPC host.
  const isT3Rpc = cliArgs?.mode === "rpc" && Boolean(process.env.T3_PI_MCP_EXTENSION_PATH);
  const terminalUI = !isNonInteractive && !isT3Rpc;

  // Load config eagerly at startup to resolve the disable list.
  // Extensions are registered once at load time, so this must happen before
  // the session_start handler fires. process.cwd() matches the session cwd
  // in the vast majority of cases.
  const startupConfig = loadConfig(process.cwd());
  configRef.current = startupConfig;
  const disabled = new Set(startupConfig.disable ?? []);

  pi.on("session_start", async (_event, ctx) => {
    configRef.current = loadConfig(ctx.cwd);
  });

  const autoMode =
    isSubagent || disabled.has("autoMode") ? undefined : registerAutoMode(pi, configRef);
  const bashGate = disabled.has("bashGate") ? undefined : registerBashGate(pi, configRef, autoMode);
  if (!disabled.has("tools")) registerCustomTools(pi);
  if (!disabled.has("autoCompaction")) registerAutoCompaction(pi, configRef);
  let codexAdapter: CodexAdapterController | undefined;
  const getAllowedTools = () => codexAdapter?.getAllowedTools() ?? pi.getActiveTools();
  const subagents = disabled.has("subagents")
    ? undefined
    : isSubagent
      ? getChildCollaboration()?.(pi, getAllowedTools)
      : createSubagents(
          pi,
          autoMode,
          bashGate,
          getAllowedTools,
          () => configRef.current.subagents ?? {},
          { fleetUI: !isT3Rpc },
        );
  subagents?.registerTools();
  codexAdapter = disabled.has("codexAdapter")
    ? undefined
    : registerCodexAdapter(
        pi,
        configRef,
        bashGate,
        cliArgs
          ? {
              tools: cliArgs.tools,
              noTools: cliArgs.noTools ? "all" : cliArgs.noBuiltinTools ? "builtin" : undefined,
            }
          : undefined,
      );
  const previewCodexPrompt = codexAdapter?.previewPrompt;

  if (isSubagent) return;

  if (!disabled.has("view")) registerView(pi);
  if (terminalUI && !disabled.has("sessionTracker"))
    registerSessionTracker(pi, configRef, autoMode);
  if (terminalUI && !disabled.has("footer")) registerFooter(pi);
  if (!isNonInteractive && !disabled.has("statusline")) registerStatusline(pi, configRef);
  if (!isNonInteractive && !disabled.has("tokenCount")) registerTokenCount(pi);
  if (terminalUI && !disabled.has("usageDashboard")) registerUsageDashboard(pi);
  if (terminalUI && !disabled.has("fzf")) registerFzfFileSearch(pi);
  if (!disabled.has("promptNormalization")) registerPromptNormalization(pi);
  if (!disabled.has("atMentionContext") || !disabled.has("skillPromptReferences"))
    registerInlineReferences(pi, {
      files: !disabled.has("atMentionContext"),
      skillsAndPrompts: !disabled.has("skillPromptReferences"),
      terminalUI: !isT3Rpc,
    });
  if (!isNonInteractive && !disabled.has("notifications"))
    registerNotifications(pi, configRef, autoMode);
  if (!isNonInteractive && !disabled.has("spotme")) registerSpotme(pi);
  const previewPonytailPrompt = disabled.has("ponytail") ? undefined : registerPonytail(pi);
  const previewSystemPrompt: ContextPromptPreview = (prompt, ctx) => {
    const withCodex =
      previewCodexPrompt?.(prompt, ctx.model, ctx.getSystemPromptOptions()) ?? prompt;
    return previewPonytailPrompt?.(withCodex) ?? withCodex;
  };
  if (terminalUI && !disabled.has("context"))
    registerContext(pi, previewSystemPrompt, codexAdapter?.previewTools);
  if (!isT3Rpc) registerBitesCommands(pi);
}
