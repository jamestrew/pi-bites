import {
  readGateTelemetry,
  type ApprovalRecord,
  type GateTelemetry,
} from "../bash-gate/telemetry.js";
import { isAutoModeUsageRow, readRawUsageRecords } from "../usage-files.js";
import { readMainAgentUsage, type MainAgentUsage } from "./main-agent-usage.js";
import { measureUsage, summarizeMeasurements, type UsageMeasurement } from "./usage-measurement.js";

type GateRecord = Extract<GateTelemetry, { type: "gate" }>;
type Response = UsageMeasurement & { servedModel: string };
interface Call {
  gate?: GateRecord;
  approval?: ApprovalRecord;
  responses: Response[];
  unnecessary?: boolean;
}

function increment(counts: Record<string, number>, key: string) {
  counts[key] = (counts[key] ?? 0) + 1;
}

function latency(values: (number | undefined)[]) {
  const measured = values.filter((value) => value !== undefined);
  return {
    measured: measured.length,
    meanMs: measured.length
      ? measured.reduce((sum, value) => sum + value, 0) / measured.length
      : null,
  };
}

function responseTotals(responses: Response[]) {
  const servedModels: Record<string, number> = {};
  for (const response of responses) increment(servedModels, response.servedModel);
  return {
    responses: responses.length,
    servedModels,
    tokens: summarizeMeasurements(responses.map((response) => response.tokens)),
    cost: summarizeMeasurements(responses.map((response) => response.cost)),
  };
}

function variantFor(gate: GateRecord, approval?: ApprovalRecord) {
  const mode = approval?.mode ?? gate.mode;
  return {
    rules: gate.rules,
    mode,
    reviewer: mode === "yolo" ? null : ((approval ? approval.reviewer : gate.reviewer) ?? null),
  };
}

function sessionFor(call: Call & { gate: GateRecord }) {
  return call.approval?.sessionId ?? call.gate.sessionId;
}

type GatedCall = Call & { gate: GateRecord };
type Variant = ReturnType<typeof variantFor>;

function summarizeCosts(calls: GatedCall[]) {
  const responses = calls.flatMap((call) => call.responses);
  const attempted = calls.filter((call) => call.approval?.verdict !== undefined);
  const missingApproval = calls.filter(
    ({ gate, approval }) => (gate.route === "direct" || gate.route === "broker") && !approval,
  ).length;
  const unmeasured = attempted.filter(
    (call) =>
      call.responses.length < (call.approval?.returnedResponses ?? 1) ||
      call.responses.some((response) => response.cost === null),
  ).length;
  return {
    knownSubtotal:
      summarizeMeasurements(responses.map((response) => response.cost)).knownSubtotal ??
      (attempted.length || missingApproval || responses.length ? null : 0),
    reviews: attempted.length,
    reviewsWithoutMeasuredCost: unmeasured,
    callsWithoutApprovalRecord: missingApproval,
    responsesWithCost: responses.filter((response) => response.cost !== null).length,
    responses: responses.length,
  };
}

function ratio(calls: GatedCall[], denominator: number, multiplier: number) {
  const coverage = summarizeCosts(calls);
  return {
    denominator,
    costPerUnit:
      denominator && coverage.knownSubtotal !== null
        ? (multiplier * coverage.knownSubtotal) / denominator
        : null,
    coverage,
  };
}

function summarizeVariant(
  variant: Variant,
  calls: GatedCall[],
  mixed: ReadonlySet<string>,
  mainUsage: ReadonlyMap<string, MainAgentUsage>,
) {
  const routes: Record<string, number> = {};
  const outcomes: Record<string, number> = {};
  const verdicts: Record<string, number> = {};
  const humanResponses: Record<string, number> = {};
  let unnecessaryDenials = 0;
  for (const { gate, approval, unnecessary } of calls) {
    increment(routes, gate.route);
    increment(outcomes, gate.outcome);
    if (approval?.verdict) increment(verdicts, approval.verdict);
    if (approval?.response) increment(humanResponses, approval.response);
    if (gate.route === "allowance") increment(humanResponses, "reuse");
    if (unnecessary && approval?.verdict === "deny") unnecessaryDenials++;
  }

  const gatedCalls = calls.filter(({ gate }) => gate.route !== "bypass");
  const sessions = new Set(calls.map(sessionFor));
  const ownerSessions = new Set(
    calls.filter((call) => !call.gate.child || call.approval).map(sessionFor),
  );
  const comparable = new Set([...ownerSessions].filter((id) => !mixed.has(id)));
  const sessionUsage = [...comparable].map((id) => [id, mainUsage.get(id)] as const);
  const sessionsWithTokens = new Set(
    sessionUsage.filter(([, usage]) => usage && usage.total === usage.measured).map(([id]) => id),
  );
  const mainAgentTokens = sessionUsage.reduce(
    (sum, [, usage]) => sum + (usage?.knownSubtotal ?? 0),
    0,
  );
  const comparableTokens = [...sessionsWithTokens].reduce(
    (sum, id) => sum + (mainUsage.get(id)?.knownSubtotal ?? 0),
    0,
  );

  return {
    variant,
    sessions: sessions.size,
    mixedSessions: [...sessions].filter((id) => mixed.has(id)).length,
    childSessionsWithoutBroker: sessions.size - ownerSessions.size,
    gatedCalls: gatedCalls.length,
    routes,
    outcomes,
    verdicts,
    humanResponses,
    unnecessaryDenials,
    unlabeledDenials: (verdicts.deny ?? 0) - unnecessaryDenials,
    reviewerLatency: latency(calls.map(({ approval }) => approval?.reviewMs)),
    humanResponseLatency: latency(calls.map(({ approval }) => approval?.humanMs)),
    reviewerUsage: responseTotals(calls.flatMap((call) => call.responses)),
    mainAgentUsage: {
      completeSessions: sessionsWithTokens.size,
      sessionsFound: sessionUsage.filter(([, usage]) => usage).length,
      comparableSessions: comparable.size,
      measuredMessages: sessionUsage.reduce((sum, [, usage]) => sum + (usage?.measured ?? 0), 0),
      messages: sessionUsage.reduce((sum, [, usage]) => sum + (usage?.total ?? 0), 0),
      knownTokens: sessionUsage.some(([, usage]) => usage?.knownSubtotal != null)
        ? mainAgentTokens
        : null,
    },
    costPerSession: ratio(
      calls.filter((call) => comparable.has(sessionFor(call))),
      comparable.size,
      1,
    ),
    costPer100GatedCalls: ratio(gatedCalls, gatedCalls.length, 100),
    costPerMillionMainAgentTokens: ratio(
      calls.filter((call) => sessionsWithTokens.has(sessionFor(call))),
      comparableTokens,
      1_000_000,
    ),
  };
}

export async function buildAutoModeReport(sessionDirectories: readonly string[]) {
  const calls = new Map<string, Call>();
  const byId = (id: string): Call => {
    const call = calls.get(id) ?? { responses: [] };
    calls.set(id, call);
    return call;
  };
  for await (const record of readGateTelemetry()) {
    const call = byId(record.id);
    if (record.type === "gate") call.gate = record;
    else if (record.type === "approval") call.approval = record;
    else call.unnecessary = true;
  }

  const uncorrelated: Response[] = [];
  for await (const raw of readRawUsageRecords()) {
    if (!isAutoModeUsageRow(raw)) continue;
    const response = {
      ...measureUsage(raw.usage),
      servedModel: `${raw.provider}/${raw.model}`,
    };
    if (typeof raw.telemetryId === "string") byId(raw.telemetryId).responses.push(response);
    else uncorrelated.push(response);
  }

  const groups = new Map<string, { variant: Variant; calls: GatedCall[] }>();
  const sessions = new Map<string, Set<string>>();
  const orphaned: Response[] = [];
  let callsWithoutGateRecord = 0;
  const recentDenials = [];
  for (const [id, call] of calls) {
    if (call.approval?.verdict === "deny") {
      recentDenials.push({
        id,
        timestamp: call.gate?.timestamp ?? null,
        outcome: call.gate?.outcome ?? null,
        humanResponse: call.approval.response ?? null,
        unnecessary: call.unnecessary === true,
      });
    }
    if (!call.gate) {
      if (call.approval || call.responses.length) callsWithoutGateRecord++;
      orphaned.push(...call.responses);
      continue;
    }
    const joined = { ...call, gate: call.gate };
    const sessionId = sessionFor(joined);
    const variant = variantFor(call.gate, call.approval);
    const key = JSON.stringify(variant);
    const group = groups.get(key) ?? { variant, calls: [] };
    group.calls.push(joined);
    groups.set(key, group);
    const variants = sessions.get(sessionId) ?? new Set<string>();
    variants.add(key);
    sessions.set(sessionId, variants);
  }
  const mixed = new Set(
    [...sessions].filter(([, variants]) => variants.size > 1).map(([id]) => id),
  );
  const mainUsage = await readMainAgentUsage(
    sessionDirectories,
    new Set([...sessions.keys()].filter((id) => !mixed.has(id))),
  );
  return {
    source: "daily-use",
    version: 1,
    variants: [...groups.values()].map(({ variant, calls }) =>
      summarizeVariant(variant, calls, mixed, mainUsage),
    ),
    mixedSessions: mixed.size,
    callsWithoutGateRecord,
    usageWithoutVersionOrDecision: responseTotals(uncorrelated),
    usageWithoutGateRecord: responseTotals(orphaned),
    recentDenials: recentDenials
      .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))
      .slice(0, 30),
  };
}
