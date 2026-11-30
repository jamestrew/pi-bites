import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { UnifiedExecResult } from "./session-manager.ts";

export const shellOutputSchema = Type.Object({
  chunk_id: Type.String(),
  wall_time_seconds: Type.Number(),
  output: Type.String(),
  exit_code: Type.Optional(Type.Number()),
  session_id: Type.Optional(Type.Number()),
  original_token_count: Type.Optional(Type.Number()),
});

export function shellToolResult(
  result: UnifiedExecResult,
  command?: string,
): AgentToolResult<UnifiedExecResult> {
  return {
    content: [{ type: "text", text: formatUnifiedExecResult(result, command) }],
    details: result,
    structuredContent: { ...result },
    isError: result.exit_code !== undefined && result.exit_code !== 0,
  };
}

export function stdinAction(args: { stop?: unknown; end_stdin?: unknown; chars?: unknown }) {
  if (args.stop === true) return "Stop";
  if (args.end_stdin === true) return "EOF";
  return typeof args.chars === "string" && args.chars.length ? "Input" : "Poll";
}

function formatUnifiedExecResult(result: UnifiedExecResult, command?: string): string {
  const sections: string[] = [];

  if (command) {
    sections.push(`Command: ${command}`);
  }
  if (result.chunk_id) {
    sections.push(`Chunk ID: ${result.chunk_id}`);
  }
  sections.push(`Wall time: ${result.wall_time_seconds.toFixed(4)} seconds`);

  if (result.exit_code !== undefined) {
    sections.push(`Process exited with code ${result.exit_code}`);
  }
  if (result.session_id !== undefined) {
    sections.push(
      `Session ${result.session_id} still running. Resume near completion with write_stdin and an appropriate yield_time_ms`,
    );
  }
  if (result.original_token_count !== undefined) {
    sections.push(`Original token count: ${result.original_token_count}`);
  }

  sections.push("Output:");
  sections.push(result.output);

  return sections.join("\n");
}
