import type { Api, Context, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { dirname, join } from "node:path";
import type { AutoModeDecision, AutoModeReviewRequest } from "./index.js";
import { appendLocalRecords, getUsageDir, readLocalRecords } from "../usage-files.js";

export interface ReviewerRound {
  context: Context;
  options: Pick<
    SimpleStreamOptions,
    "reasoning" | "thinkingBudgets" | "maxTokens" | "timeoutMs" | "sessionId"
  >;
}

interface DenialTrace {
  version: 1;
  id: string;
  timestamp: number;
  request: Pick<AutoModeReviewRequest, "command" | "execution" | "toolName" | "toolCallId">;
  model: Pick<Model<Api>, "provider" | "id" | "api">;
  rounds: ReviewerRound[];
  decision: AutoModeDecision;
}

function traceFile(id: string): string | undefined {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return;
  return join(dirname(getUsageDir()), "automode-denials", `${id}.jsonl`);
}

export function recordDenialTrace(trace: DenialTrace): void {
  const file = traceFile(trace.id);
  if (file) {
    void appendLocalRecords(file, [trace]).catch(() => {
      // A trace write cannot change the review outcome.
    });
  }
}

export async function readDenialTrace(id: string): Promise<unknown> {
  const file = traceFile(id);
  if (!file) return undefined;
  for await (const trace of readLocalRecords(file)) return trace;
}
