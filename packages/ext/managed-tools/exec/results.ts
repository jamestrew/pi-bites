import type { UnifiedExecResult } from "./session-manager.js";
import {
  consumeOutput,
  generateChunkId,
  peekOutputSince,
  type ExecOutputSessionState,
} from "./output.js";

interface ExecResultSessionState extends ExecOutputSessionState {
  id: number;
  exitCode: number | undefined;
}

function fromSnapshot(
  session: ExecResultSessionState,
  waitMs: number,
  snapshot: { output: string; original_token_count?: number | undefined },
): UnifiedExecResult {
  const result: UnifiedExecResult = {
    chunk_id: generateChunkId(),
    wall_time_seconds: waitMs / 1000,
    output: snapshot.output,
  };
  if (snapshot.original_token_count !== undefined)
    result.original_token_count = snapshot.original_token_count;
  if (session.exitCode === undefined) result.session_id = session.id;
  else result.exit_code = session.exitCode;
  return result;
}

export function makeExecResult(
  session: ExecResultSessionState,
  waitMs: number,
  maxOutputTokens?: number,
): UnifiedExecResult {
  return fromSnapshot(session, waitMs, consumeOutput(session, maxOutputTokens));
}

export function makeSnapshotSince(
  session: ExecResultSessionState,
  waitMs: number,
  baselineOffset: number,
  maxOutputTokens?: number,
): UnifiedExecResult {
  return fromSnapshot(session, waitMs, peekOutputSince(session, baselineOffset, maxOutputTokens));
}
