import { pinExecLaunch } from "./launch-context.js";
import { Text, truncateToWidth } from "@earendil-works/pi-tui";
import {
  keyHint,
  type AgentToolResult,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { BashGateController } from "../../bash-gate/index.js";
import type { observeScripts } from "../script-observations.js";
import { Type, type Static } from "typebox";

import { sanitizeText } from "../../shared/terminal-text.js";
import { shellOutputSchema, shellToolResult } from "./format.js";
import type { ExecSessionManager, UnifiedExecResult } from "./session-manager.js";

const COLLAPSED_OUTPUT_LINES = 5;

interface RenderTheme {
  bold(text: string): string;
  fg(role: string, text: string): string;
}

function expandHint(context: { keyHint?: typeof keyHint }): string {
  try {
    return (
      context.keyHint?.("app.tools.expand", "to expand") ?? keyHint("app.tools.expand", "to expand")
    );
  } catch {
    return "ctrl+o to expand";
  }
}

export function renderExecScanline(
  action: string,
  command: unknown,
  suffix: string,
  theme: RenderTheme,
): string {
  const summary = typeof command === "string" ? sanitizeText(command).trim() : "";
  const detail = `${summary ? ` ${summary}` : ""}${suffix}`;
  return theme.bold(action) + (detail ? theme.fg("accent", detail) : "");
}

type ExecRenderDetails = Pick<UnifiedExecResult, "output" | "wall_time_seconds" | "session_id">;

function textContent(result: AgentToolResult<ExecRenderDetails>): string {
  return result.content
    .filter((item): item is { type: "text"; text: string } => item.type === "text")
    .map(({ text }) => text)
    .join("\n");
}

function modelInputTokenCount(result: AgentToolResult<ExecRenderDetails>): number {
  return Math.ceil(textContent(result).length / 4);
}

function execOutput(result: AgentToolResult<ExecRenderDetails>): string {
  const details = result.details as ExecRenderDetails | undefined;
  return sanitizeText(details?.output ?? textContent(result))
    .replace(/^(?:[\t ]*\n)+/, "")
    .replace(/[\t ]*(?:\n[\t ]*)+$/, "");
}

function execStatus(
  result: AgentToolResult<ExecRenderDetails>,
  isPartial: boolean,
  isError: boolean,
  startedAt?: number,
  endedAt?: number,
  showInputTokens = true,
): string | undefined {
  const details = result.details as ExecRenderDetails | undefined;
  if (isPartial) return details ? `Elapsed ${details.wall_time_seconds.toFixed(1)}s` : undefined;
  const inputTokens = showInputTokens ? modelInputTokenCount(result) : 0;
  const tokenSuffix =
    inputTokens > 0 ? ` · ~${inputTokens.toLocaleString("en-US")} input tokens` : "";
  if (details?.session_id !== undefined)
    return `Running in session ${details.session_id} · ${details.wall_time_seconds.toFixed(1)}s${tokenSuffix}`;
  const seconds =
    details?.wall_time_seconds ??
    (startedAt === undefined ? undefined : ((endedAt ?? Date.now()) - startedAt) / 1000);
  return seconds === undefined || (!details && !isError)
    ? undefined
    : `Took ${seconds.toFixed(1)}s${tokenSuffix}`;
}

export function renderExecResult(
  result: AgentToolResult<ExecRenderDetails>,
  options: {
    expanded: boolean;
    isPartial: boolean;
    showInputTokens?: boolean;
    onHiddenContent?: (hidden: boolean) => void;
  },
  theme: RenderTheme,
  context: {
    isError: boolean;
    state: { startedAt?: number; endedAt?: number };
    keyHint?: typeof keyHint;
  },
) {
  if (!options.isPartial || context.isError) context.state.endedAt ??= Date.now();
  const output = execOutput(result);
  const outputText = new Text(
    output
      .split("\n")
      .map((line) => theme.fg("dim", line))
      .join("\n"),
    0,
    0,
  );
  const status = execStatus(
    result,
    options.isPartial,
    context.isError,
    context.state.startedAt,
    context.state.endedAt,
    options.showInputTokens,
  );
  const statusText = status ? new Text(theme.fg("dim", status), 0, 0) : undefined;
  return {
    render(width: number) {
      const lines = output ? outputText.render(width) : [];
      const visible = options.expanded ? lines : lines.slice(-COLLAPSED_OUTPUT_LINES);
      const hidden = lines.length - visible.length;
      options.onHiddenContent?.(hidden > 0);
      const rendered: string[] = [...visible];
      if (statusText) {
        if (rendered.length) rendered.push("");
        rendered.push(...statusText.render(width));
      }
      if (hidden > 0) {
        const hint =
          theme.fg("dim", `... (${hidden} earlier lines, `) +
          expandHint(context) +
          theme.fg("dim", ")");
        rendered.push(truncateToWidth(hint, width, "…"));
      }
      return rendered.length ? ["", ...rendered] : rendered;
    },
    invalidate() {
      outputText.invalidate();
      statusText?.invalidate();
    },
  };
}

const parameters = Type.Object({
  cmd: Type.String({
    description:
      "Raw command string interpreted by the current shell; do not quote the entire command.",
  }),
  workdir: Type.Optional(
    Type.String({ description: "Working directory, relative to the session cwd or absolute." }),
  ),
  shell: Type.Optional(
    Type.String({ description: "Shell executable. Defaults to Pi's configured shell." }),
  ),
  stdin: Type.Optional(
    Type.Boolean({
      description:
        "Keep a writable stdin pipe open. Defaults to false. No pseudo-terminal is allocated.",
    }),
  ),
  yield_time_ms: Type.Optional(
    Type.Integer({
      minimum: 0,
      maximum: Number.MAX_SAFE_INTEGER,
      description: "Wait before yielding output. Defaults to 10000 ms; clamps to 250–30000 ms.",
    }),
  ),
  max_output_tokens: Type.Optional(
    Type.Integer({
      minimum: 0,
      maximum: Number.MAX_SAFE_INTEGER,
      description: "Output token budget. Defaults to 10000 tokens.",
    }),
  ),
  login: Type.Optional(
    Type.Boolean({ description: "Start the shell as a login shell. Defaults to true." }),
  ),
});

function canonicalArguments(args: unknown): Static<typeof parameters> {
  if (!args || typeof args !== "object") return args as Static<typeof parameters>;
  const value = args as Record<string, unknown>;
  return {
    ...value,
    cmd: (value.cmd ?? value.command) as string,
    ...(typeof (value.workdir ?? value.cwd) === "string"
      ? { workdir: (value.workdir ?? value.cwd) as string }
      : {}),
    ...(typeof value.shell === "string" ? { shell: value.shell } : {}),
    ...(typeof value.stdin === "boolean" ? { stdin: value.stdin } : {}),
    ...(typeof (value.yield_time_ms ?? value.yield_time) === "number"
      ? { yield_time_ms: (value.yield_time_ms ?? value.yield_time) as number }
      : {}),
    ...(typeof value.max_output_tokens === "number"
      ? { max_output_tokens: value.max_output_tokens }
      : {}),
    ...(typeof value.login === "boolean" ? { login: value.login } : {}),
  } as Static<typeof parameters>;
}

export function createExecCommandTool(
  sessions: ExecSessionManager,
  options: {
    gate?: Pick<BashGateController, "captureSession">;
    isSelected?: () => boolean;
    observeLaunch?: ReturnType<typeof observeScripts>["launch"];
  } = {},
): ToolDefinition<typeof parameters, UnifiedExecResult, { startedAt?: number; endedAt?: number }> {
  return {
    name: "exec_command",
    label: "exec_command",
    description:
      "Run a shell command. Long-running commands return a session_id that can be resumed with write_stdin.",
    promptSnippet: "Run shell commands with resumable sessions",
    executionMode: "parallel",
    parameters,
    outputSchema: shellOutputSchema,
    prepareArguments: canonicalArguments,
    async execute(id, params, signal, onUpdate, ctx) {
      // Resolve before any approval; neither the gate nor the launch needs a live ctx afterward.
      signal?.throwIfAborted();
      const launch = pinExecLaunch(params, ctx);
      const authorization = options.gate?.captureSession(ctx);
      const observation = options.observeLaunch?.(id, launch);
      const run = async () => {
        signal?.throwIfAborted();
        if (options.isSelected?.() === false) throw new Error("exec_command is unselected");
        const result = await sessions.exec(launch, signal, (update) => {
          observation?.remember(update.session_id);
          onUpdate?.(shellToolResult(update, launch.cmd));
        });
        observation?.remember(result.session_id);
        return shellToolResult(result, launch.cmd);
      };
      return authorization
        ? await authorization.authorize(
            {
              toolCallId: id,
              toolName: "exec_command",
              command: launch.cmd,
              execution: launch.execution,
              ...(signal ? { signal } : {}),
              ...(observation ? { nestedEvidence: observation.nestedEvidence } : {}),
            },
            run,
          )
        : await run();
    },
    renderCall(args, theme, context) {
      if (context.executionStarted) context.state.startedAt ??= Date.now();
      return new Text(
        renderExecScanline("Exec", args.cmd, args.stdin === true ? " (stdin)" : "", theme),
        0,
        0,
      );
    },
    renderResult(result, { expanded, isPartial }, theme, context) {
      return renderExecResult(result, { expanded, isPartial }, theme, context);
    },
  };
}
