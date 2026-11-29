import { join } from "node:path";
import { Type, type Static } from "typebox";
import * as Value from "typebox/value";
import { appendLocalRecords, getUsageDir, readLocalRecords } from "../usage-files.js";
import { createRecordQueue } from "../shared/record-queue.js";

const reviewerSchema = Type.Object({
  prompt: Type.String(),
  model: Type.Union([Type.String(), Type.Null()]),
  thinking: Type.String(),
});
export type ReviewerVariant = Static<typeof reviewerSchema>;

const mode = Type.Union([Type.Literal("auto"), Type.Literal("strict"), Type.Literal("yolo")]);
const identity = { version: Type.Literal(1), id: Type.String() };
const schema = Type.Union([
  Type.Object({
    ...identity,
    type: Type.Literal("gate"),
    timestamp: Type.Number(),
    child: Type.Optional(Type.Boolean()),
    sessionId: Type.String(),
    rules: Type.String(),
    mode,
    reviewer: Type.Optional(reviewerSchema),
    route: Type.Union([
      Type.Literal("rule-cleared"),
      Type.Literal("direct"),
      Type.Literal("broker"),
      Type.Literal("allowance"),
      Type.Literal("policy"),
      Type.Literal("bypass"),
    ]),
    outcome: Type.Union([
      Type.Literal("allow"),
      Type.Literal("block"),
      Type.Literal("cancelled"),
      Type.Literal("failure"),
    ]),
  }),
  Type.Object({
    ...identity,
    type: Type.Literal("approval"),
    sessionId: Type.String(),
    mode,
    reviewer: Type.Optional(reviewerSchema),
    verdict: Type.Optional(
      Type.Union([
        Type.Literal("allow"),
        Type.Literal("deny"),
        Type.Literal("timeout"),
        Type.Literal("failure"),
        Type.Literal("cancelled"),
      ]),
    ),
    reviewMs: Type.Optional(Type.Number()),
    returnedResponses: Type.Optional(Type.Number()),
    humanMs: Type.Optional(Type.Number()),
    response: Type.Optional(
      Type.Union([
        Type.Literal("allow-once"),
        Type.Literal("allow-session"),
        Type.Literal("reuse"),
        Type.Literal("deny"),
        Type.Literal("cancelled"),
        Type.Literal("failure"),
      ]),
    ),
  }),
  Type.Object({ ...identity, type: Type.Literal("unnecessary"), timestamp: Type.Number() }),
]);

export type GateTelemetry = Static<typeof schema>;
export type ApprovalRecord = Extract<GateTelemetry, { type: "approval" }>;
export type ApprovalTelemetry = Pick<ApprovalRecord, "id" | "sessionId" | "mode" | "reviewer">;

const telemetryFile = () => join(getUsageDir(), "bash-gate.events");
const enqueue = createRecordQueue<GateTelemetry>(appendLocalRecords);

export function recordGateTelemetry(record: GateTelemetry): void {
  enqueue(telemetryFile(), record);
}

export async function* readGateTelemetry(): AsyncGenerator<GateTelemetry> {
  for await (const value of readLocalRecords(telemetryFile())) {
    if (Value.Check(schema, value)) yield value;
  }
}

export async function markUnnecessaryDenial(id: string): Promise<boolean> {
  let denied = false;
  for await (const record of readGateTelemetry()) {
    if (record.id !== id) continue;
    if (record.type === "unnecessary") return true;
    if (record.type === "approval" && record.verdict === "deny") denied = true;
  }
  if (denied) {
    await appendLocalRecords(telemetryFile(), [
      { type: "unnecessary", version: 1, id, timestamp: Date.now() },
    ]);
  }
  return denied;
}
