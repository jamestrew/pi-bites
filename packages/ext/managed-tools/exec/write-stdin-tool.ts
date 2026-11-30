import { Text } from "@earendil-works/pi-tui";
import type { OwnedToolDefinition } from "../tool-execution.js";
import { Type } from "typebox";

import { shellOutputSchema, shellToolResult, stdinAction } from "./format.js";
import { renderExecResult, renderExecScanline } from "./command-tool.js";
import type { ExecSessionManager, UnifiedExecResult, WriteStdinInput } from "./session-manager.js";

const parameters = Type.Object({
  session_id: Type.Integer({
    minimum: 0,
    maximum: Number.MAX_SAFE_INTEGER,
    description: "Session identifier returned by exec_command.",
  }),
  stop: Type.Optional(
    Type.Boolean({ description: "Terminate this owned process and its descendants." }),
  ),
  end_stdin: Type.Optional(
    Type.Boolean({ description: "Close opted-in stdin after sending chars." }),
  ),
  chars: Type.Optional(
    Type.String({
      description: "Characters to write. Omit or pass empty to poll without writing.",
    }),
  ),
  yield_time_ms: Type.Optional(
    Type.Integer({
      minimum: 0,
      maximum: Number.MAX_SAFE_INTEGER,
      description:
        "Wait before yielding output. Non-empty writes default to 250 ms; empty polls default to 5000 ms and clamp to 5000–300000 ms.",
    }),
  ),
  max_output_tokens: Type.Optional(
    Type.Integer({
      minimum: 0,
      maximum: Number.MAX_SAFE_INTEGER,
      description: "Output token budget. Defaults to 10000 tokens.",
    }),
  ),
});

function canonicalArguments(args: unknown): WriteStdinInput {
  if (!args || typeof args !== "object") return args as WriteStdinInput;
  const value = args as Record<string, unknown>;
  return {
    session_id: (value.session_id ?? value.sessionId ?? value.process_id) as number,
    ...(typeof (value.chars ?? value.input) === "string"
      ? { chars: (value.chars ?? value.input) as string }
      : {}),
    ...(typeof (value.yield_time_ms ?? value.yield_time) === "number"
      ? { yield_time_ms: (value.yield_time_ms ?? value.yield_time) as number }
      : {}),
    ...(typeof value.stop === "boolean" ? { stop: value.stop } : {}),
    ...(typeof value.end_stdin === "boolean" ? { end_stdin: value.end_stdin } : {}),
    ...(typeof value.max_output_tokens === "number"
      ? { max_output_tokens: value.max_output_tokens }
      : {}),
  };
}

export function createWriteStdinTool(
  sessions: ExecSessionManager,
): OwnedToolDefinition<
  typeof parameters,
  UnifiedExecResult,
  { startedAt?: number; endedAt?: number }
> {
  return {
    name: "write_stdin",
    label: "write_stdin",
    description:
      "Poll or stop an exec_command session, or write to or close its opted-in stdin pipe.",
    promptSnippet: "Resume or interact with shell sessions",
    executionMode: "parallel",
    parameters,
    outputSchema: shellOutputSchema,
    prepareArguments: canonicalArguments,
    async execute(_toolCallId, params, signal, onUpdate) {
      const command = sessions.getSessionCommand(params.session_id);
      const result = await sessions.write(params, signal, (update) =>
        onUpdate?.(shellToolResult(update, command)),
      );
      return shellToolResult(result, command);
    },
    renderCall(args, theme, context) {
      if (context.executionStarted) context.state.startedAt ??= Date.now();
      const command = sessions.getSessionCommand(args.session_id);
      return new Text(
        renderExecScanline(stdinAction(args), command ?? `session ${args.session_id}`, "", theme),
        0,
        0,
      );
    },
    renderResult(result, { expanded, isPartial }, theme, context) {
      return renderExecResult(result, { expanded, isPartial }, theme, context);
    },
  };
}
