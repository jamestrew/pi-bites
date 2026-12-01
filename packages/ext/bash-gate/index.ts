import { recordGateTelemetry, type GateTelemetry } from "./telemetry.js";
import { requestCommandApproval } from "./approval.js";
import { waitForOperation } from "../shared/abortable-wait.js";
import type { ShellAuthorizationDecision } from "./authorization.js";
import { pinExecLaunch } from "../managed-tools/exec/launch-context.js";
import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { BashGateMode, BashGateRule, BitesConfig } from "../config.js";
import { requestSubagentApproval } from "./events.js";
import type { AutoModeController } from "../automode/index.js";
import { ShellAuthorizationTransactions } from "./authorization.js";
import {
  createCommandRulesVersion,
  findMatchedPatterns,
  resolveEffectiveRules,
  subagentMetadata,
  policyForSubagent,
} from "./policy.js";
export {
  findMatchedPattern,
  findMatchedPatterns,
  DEFAULT_BASH_GATE_RULES,
  subagentBashGatePolicy,
} from "./policy.js";
export type { BashGateMatch } from "./policy.js";
export type { ApprovalRequest } from "./events.js";

export interface CommandExecutionContext {
  cwd: string;
  shell?: string;
  argv?: readonly string[];
  login?: boolean;
  stdin?: boolean;
  requestedTimeoutSeconds?: number;
}

export interface CommandAuthorizationRequest {
  nestedEvidence?: readonly unknown[];
  execution: CommandExecutionContext;
  toolCallId: string;
  toolName: "bash" | "exec_command";
  command: string;
  signal?: AbortSignal;
}

/** Capture while ctx is active. The callback must launch synchronously; never defer it.
 * Callers validate arguments first and give every nested launch its own toolCallId.
 * Denial rejects only this launch. Runtime/cell cancellation remains the caller's job.
 */
export interface CommandAuthorizationSession {
  authorize<T>(request: CommandAuthorizationRequest, launch: () => T): Promise<T>;
}

export interface BashGateController {
  /** Native exec_command authorizes at execute, with its per-call cancellation signal. */
  manageExecCommand(): void;
  isYolo(): boolean;
  getMode(): BashGateMode;
  captureSession(ctx: ExtensionContext): CommandAuthorizationSession;
}

function commandPolicyRequest(
  toolName: string,
  input: Record<string, unknown>,
): { command: string; toolName: CommandAuthorizationRequest["toolName"] } | undefined {
  if (toolName === "bash" && typeof input.command === "string") {
    return { command: input.command, toolName };
  }
  if (toolName === "exec_command" && typeof input.cmd === "string") {
    return { command: input.cmd, toolName };
  }
  return undefined;
}

/**
 * When a command is approved, add the time spent waiting in the gate to the
 * timeout (if one was set by the model). This is necessary because the TUI
 * elapsed timer starts at `tool_execution_start` — which fires *before* our
 * gate handler runs — so the timer is already counting while the user reads
 * the prompt. The actual process `setTimeout` inside `ops.exec()` only starts
 * after `spawn()`, which is after this handler returns, so the spawned process
 * always gets its full intended timeout. By compensating `event.input.timeout`
 * here we keep the displayed elapsed time consistent with the timeout value.
 */
function compensateTimeout(input: Record<string, unknown>, gateStartMs: number): void {
  if (typeof input.timeout !== "number") return;
  const gateWaitSec = (Date.now() - gateStartMs) / 1000;
  input.timeout = input.timeout + gateWaitSec;
}

export default function registerBashGate(
  pi: ExtensionAPI,
  configRef: { current: BitesConfig },
  autoMode?: Pick<AutoModeController, "setMode" | "review" | "reviewerVariant">,
): BashGateController {
  pi.registerFlag("yolo", {
    description: "Run shell commands without safety review or approval (locks YOLO mode)",
    type: "boolean",
    default: false,
  });

  let managedExecCommand = false;
  let rules: BashGateRule[] = [];
  let childSession = false;
  const versionRules = createCommandRulesVersion();
  let rulesVersion = versionRules(rules);
  let mode: BashGateMode = "auto";
  const getMode = (): BashGateMode => (pi.getFlag("yolo") ? "yolo" : mode);
  let owner = new AbortController();
  const usedCallIds = new Set<string>();
  const authorizations = new ShellAuthorizationTransactions(pi);
  const sessionAllowed = new Set<string>();
  const finishedSubagents = new Set<string>();
  const activeSubagentGenerations = new Map<string, number>();

  function syncYoloStatus(ctx: ExtensionContext): void {
    ctx.ui.setStatus("bash-gate-yolo", getMode() === "yolo" ? "🔥 YOLO" : undefined);
  }

  pi.on("session_start", (_event, ctx) => {
    endSession();
    owner = new AbortController();
    usedCallIds.clear();
    authorizations.sessionStarted();
    rules = resolveEffectiveRules(configRef.current);
    rulesVersion = versionRules(rules);
    childSession = subagentMetadata(ctx.sessionManager.getEntries()) !== undefined;
    mode = configRef.current.bashGate?.mode ?? "auto";
    autoMode?.setMode(getMode(), ctx);
    sessionAllowed.clear();
    finishedSubagents.clear();
    activeSubagentGenerations.clear();
    syncYoloStatus(ctx);
  });
  function endSession(): void {
    authorizations.sessionEnded();
    owner.abort(new Error("Bash gate: owning session changed before authorization completed."));
  }
  pi.on("session_shutdown", endSession);
  // Flush while the source branch is still active. A later hook or a cancelled
  // summary can stop navigation, so renew ownership here rather than waiting for
  // session_tree. Session allowances retain their original live-session lifetime.
  pi.on("session_before_tree", () => {
    endSession();
    owner = new AbortController();
    authorizations.sessionStarted();
  });

  pi.registerShortcut("alt+y", {
    description: "Cycle bash-gate mode: YOLO, Auto, Strict",
    handler: async (ctx) => {
      if (pi.getFlag("yolo")) {
        ctx.ui.notify("Bash gate mode is fixed to YOLO by --yolo.", "info");
        return;
      }

      mode = getMode() === "yolo" ? "auto" : getMode() === "auto" ? "strict" : "yolo";
      autoMode?.setMode(mode, ctx);
      syncYoloStatus(ctx);
      ctx.ui.notify(
        {
          yolo: "YOLO: shell commands run without approval.",
          auto: "Auto: AI reviews gated commands; you can override denials.",
          strict: "Strict: AI reviews gated commands; denials stay blocked.",
        }[mode],
        "info",
      );
    },
  });

  function clearSubagentAllowances(eventData: { id: string; generation?: number }): void {
    const agentId = eventData.id;
    const activeGeneration = activeSubagentGenerations.get(agentId);
    if (
      eventData.generation !== undefined &&
      activeGeneration !== undefined &&
      activeGeneration !== eventData.generation
    )
      return;
    finishedSubagents.add(agentId);
    const prefix = `subagent:${agentId}:`;
    for (const key of sessionAllowed) {
      if (key.startsWith(prefix)) sessionAllowed.delete(key);
    }
  }

  pi.events.on("subagents:started", (data) => {
    const event = data as { id: string; generation: number };
    if ((activeSubagentGenerations.get(event.id) ?? 0) > event.generation) return;
    activeSubagentGenerations.set(event.id, event.generation);
    finishedSubagents.delete(event.id);
  });
  pi.events.on("subagents:completed", (data) =>
    clearSubagentAllowances(data as { id: string; generation?: number }),
  );
  pi.events.on("subagents:failed", (data) =>
    clearSubagentAllowances(data as { id: string; generation?: number }),
  );

  function captureSession(ctx: ExtensionContext): CommandAuthorizationSession {
    const ownerSignal = owner.signal;
    const contextSignal = ctx.signal;
    const hasUI = ctx.hasUI;
    const ui = ctx.ui;
    const sessionManager = ctx.sessionManager;
    const entries = [...sessionManager.getEntries()];
    const sessionId = sessionManager.getSessionId();
    const child = childSession;
    const reviewCtx = {
      modelRegistry: ctx.modelRegistry,
      model: ctx.model,
      signal: ctx.signal,
      sessionManager,
    };
    return {
      async authorize(request, launch) {
        const { command, toolName, toolCallId } = request;
        const execution = structuredClone(request.execution);
        const nestedEvidence = structuredClone(request.nestedEvidence);
        ownerSignal.throwIfAborted();
        if (!toolCallId || usedCallIds.has(toolCallId))
          throw new Error("Bash gate: command requires a unique toolCallId.");
        usedCallIds.add(toolCallId);
        const signal = AbortSignal.any([
          ownerSignal,
          ...[contextSignal, request.signal].filter(
            (value): value is AbortSignal => value !== undefined,
          ),
        ]);
        const wait = <T>(promise: Promise<T>) => waitForOperation(promise, signal);
        const authorization = authorizations.begin({ version: 1, command, toolName, toolCallId });
        const observation: Extract<GateTelemetry, { type: "gate" }> | undefined = sessionId
          ? {
              type: "gate",
              version: 1,
              id: randomUUID(),
              sessionId,
              timestamp: Date.now(),
              rules: rulesVersion,
              child,
              mode: getMode(),
              route: "policy",
              outcome: "failure",
            }
          : undefined;
        if (observation) observation.reviewer = autoMode?.reviewerVariant?.(reviewCtx.model);
        let failed = false;
        async function decide(): Promise<ShellAuthorizationDecision> {
          signal.throwIfAborted();
          const matchedPatterns = await wait(findMatchedPatterns(command, rules));
          signal.throwIfAborted();
          if (observation) observation.mode = getMode();
          if (matchedPatterns.length === 0) {
            if (observation) observation.route = "rule-cleared";
            return { outcome: "allow", authorization: "not-reviewed" };
          }

          const matchedPatternLabels = matchedPatterns.map((match) => match.label);
          const sessionAllowKey = matchedPatternLabels.join(" && ");
          const metadata = subagentMetadata(entries);
          const subagentPolicy = policyForSubagent(metadata);
          const effectiveSessionAllowKey = metadata?.agentId
            ? `subagent:${metadata.agentId}:${sessionAllowKey}`
            : sessionAllowKey;

          // --yolo bypasses every gate; shortcut YOLO reaches default subagents via the parent broker.
          if (pi.getFlag("yolo") || (getMode() === "yolo" && metadata === undefined)) {
            if (observation) observation.route = "bypass";
            return { outcome: "allow", authorization: "not-reviewed" };
          }

          // Pattern was already approved for this session — run silently.
          if (!metadata && getMode() === "auto" && sessionAllowed.has(effectiveSessionAllowKey)) {
            if (observation) observation.route = "allowance";
            return { outcome: "allow", authorization: "human-approved" };
          }
          if (subagentPolicy === "deny") {
            return {
              outcome: "block",
              reason: "Bash gate: gated command not allowed for this subagent.",
            };
          }

          if (subagentPolicy === "prompt") {
            if (!metadata?.agentId || finishedSubagents.has(metadata.agentId)) {
              return {
                outcome: "block",
                reason: "Bash gate: subagent identity is unavailable or finished.",
              };
            }

            if (observation) observation.route = "broker";
            const subagentGate = {
              cwd: execution.cwd,
              command,
              toolName,
              requiresHuman: false,
            } as const;
            pi.events.emit("bites:bash_gate", subagentGate);
            try {
              const reasons = matchedPatterns.flatMap((match) =>
                match.reason === undefined ? [] : [match.reason],
              );
              const result = await wait(
                requestSubagentApproval(
                  pi,
                  {
                    toolCallId,
                    telemetryId: observation?.id,
                    agentId: metadata.agentId,
                    agentSessionId: metadata.agentSessionId,
                    title: metadata.title,
                    command,
                    execution,
                    ...(nestedEvidence ? { nestedEvidence } : {}),
                    toolName,
                    labels: matchedPatternLabels,
                    reasons,
                    sessionAllowKey,
                  },
                  signal,
                ),
              );

              signal.throwIfAborted();
              if (finishedSubagents.has(metadata.agentId)) {
                return {
                  outcome: "block",
                  reason: "Bash gate: subagent finished before approval.",
                };
              }

              if (result.outcome === "allow-session") {
                return {
                  outcome: "allow",
                  authorization: result.authorization,
                };
              }

              if (result.outcome === "allow") {
                if (observation && result.authorization === "not-reviewed")
                  observation.route = "bypass";
                return {
                  outcome: "allow",
                  authorization: result.authorization,
                };
              }

              if (result.outcome === "failure") {
                failed = true;
                return {
                  outcome: "block",
                  reason: `Bash gate: parent approval failed closed: ${result.message}`,
                };
              }

              if (result.source === "automode") {
                return {
                  outcome: "block",
                  reason: `Automode denied this command${result.rationale ? `: ${result.rationale}` : "."} Do not pursue the same outcome through a workaround or indirect execution; use a materially safer alternative or ask the user.`,
                };
              }

              return {
                outcome: "block",
                reason: "Bash gate: command was denied by parent approval.",
              };
            } finally {
              pi.events.emit("bites:bash_gate_resolved", subagentGate);
            }
          }

          const approvalMode = getMode();
          if (observation) {
            observation.route = "direct";
            observation.mode = approvalMode;
            observation.reviewer = autoMode?.reviewerVariant?.(reviewCtx.model);
          }
          const review = autoMode
            ? (observeResponse?: () => void) =>
                autoMode.review(
                  {
                    command,
                    execution,
                    ...(nestedEvidence ? { nestedEvidence } : {}),
                    toolName,
                    toolCallId,
                    telemetryId: observation?.id,
                    observeResponse,
                  },
                  { ...reviewCtx, signal },
                )
            : undefined;
          const autoGate = { cwd: execution.cwd, command, toolName, requiresHuman: false } as const;
          if (review) pi.events.emit("bites:bash_gate", autoGate);
          try {
            const result = await wait(
              requestCommandApproval({
                pi,
                ui,
                cwd: execution.cwd,
                command,
                toolName,
                signal,
                hasUI,
                mode: approvalMode === "strict" ? "strict" : "auto",
                sessionAllowKey,
                review,
                telemetry: observation && {
                  id: observation.id,
                  sessionId: observation.sessionId,
                  mode: approvalMode,
                  reviewer: observation.reviewer,
                },
                isAllowed: () =>
                  getMode() === "auto" && sessionAllowed.has(effectiveSessionAllowKey),
                rememberAllowance: () => {
                  if (getMode() === "auto") sessionAllowed.add(effectiveSessionAllowKey);
                },
                checkCurrent: () => {
                  if (getMode() !== approvalMode)
                    throw new Error("Bash gate mode changed during review.");
                },
                failureMessage: (message, phase) =>
                  phase === "review"
                    ? `Automode review failed closed: ${message}`
                    : `Bash gate: authorization failed closed: ${message}`,
              }),
            );
            signal.throwIfAborted();
            if (result.outcome === "allow" || result.outcome === "allow-session")
              return { outcome: "allow", authorization: result.authorization };
            if (result.outcome === "failure") {
              failed = true;
              return { outcome: "block", reason: result.message };
            }
            if (result.source === "automode") {
              return {
                outcome: "block",
                reason: `Automode denied this command${result.rationale ? `: ${result.rationale}` : "."} Do not pursue the same outcome through a workaround; use a materially safer alternative or ask the user.`,
              };
            }
            return {
              outcome: "block",
              reason: hasUI
                ? "Bash gate: command was denied by the user."
                : "Bash gate: no UI available for confirmation.",
            };
          } finally {
            if (review) pi.events.emit("bites:bash_gate_resolved", autoGate);
          }
        }
        let decision: ShellAuthorizationDecision;
        try {
          decision = await decide();
          signal.throwIfAborted();
        } catch (error) {
          failed = true;
          decision = {
            outcome: "block",
            reason: signal.aborted
              ? ownerSignal.aborted
                ? "Bash gate: owning session changed before authorization completed."
                : "Bash gate: command authorization cancelled."
              : `Bash gate: authorization failed closed: ${error instanceof Error ? error.message : String(error)}`,
          };
        }
        const blocked = authorization.complete(decision);
        if (observation) {
          observation.outcome = signal.aborted
            ? "cancelled"
            : failed
              ? "failure"
              : decision.outcome;
          recordGateTelemetry(observation);
        }
        if (blocked) throw new Error(blocked.reason);
        signal.throwIfAborted();
        return await launch();
      },
    };
  }

  pi.on("tool_call", async (event, ctx) => {
    if (managedExecCommand && event.toolName === "exec_command") return;
    const input = event.input as Record<string, unknown>;
    const command = commandPolicyRequest(event.toolName, input);
    if (!command) return undefined;
    const gateStartMs = Date.now();
    try {
      let execution: CommandExecutionContext;
      if (command.toolName === "exec_command") {
        // A separately registered exec_command still uses the event-based policy.
        const pinned = pinExecLaunch({ ...input, cmd: command.command }, ctx).execution;
        Object.assign(input, {
          workdir: pinned.cwd,
          shell: pinned.shell,
          login: pinned.login,
          stdin: pinned.stdin,
        });
        execution = pinned;
      } else {
        execution = {
          cwd: ctx.cwd,
          ...(typeof input.timeout === "number" ? { requestedTimeoutSeconds: input.timeout } : {}),
        };
      }
      await captureSession(ctx).authorize(
        { ...command, execution, toolCallId: event.toolCallId || randomUUID() },
        () => undefined,
      );
      compensateTimeout(event.input, gateStartMs);
      return undefined;
    } catch (error) {
      return { block: true, reason: error instanceof Error ? error.message : String(error) };
    }
  });

  return {
    manageExecCommand: () => {
      managedExecCommand = true;
    },
    isYolo: () => getMode() === "yolo",
    getMode,
    captureSession,
  };
}
