import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { BashGateApprovalResult } from "./events.js";
import { waitForOperation } from "../shared/abortable-wait.js";
import { recordGateTelemetry, type ApprovalRecord, type ApprovalTelemetry } from "./telemetry.js";
import { promptAutoModeEscalation } from "./automode-escalation.js";

interface CommandApprovalOptions {
  pi: Pick<ExtensionAPI, "events">;
  ui: Pick<ExtensionContext["ui"], "select" | "notify">;
  hasUI: boolean;
  cwd: string;
  command: string;
  toolName?: "bash" | "exec_command";
  signal: AbortSignal;
  mode: "auto" | "strict";
  sessionAllowKey: string;
  isAllowed: () => boolean;
  rememberAllowance: () => void;
  review?: (
    observeResponse?: () => void,
  ) => Promise<{ outcome: "allow" | "deny"; rationale?: string }>;
  telemetry?: ApprovalTelemetry;
  checkCurrent?: () => void;
  failureMessage?: (message: string, phase: "review" | "authorization") => string;
}

/** Dependencies must be captured while the owning extension context is active. */
export async function requestCommandApproval(
  options: CommandApprovalOptions,
): Promise<BashGateApprovalResult> {
  const { pi, ui, cwd, command, toolName, signal, isAllowed } = options;
  const record: ApprovalRecord | undefined = options.telemetry
    ? { type: "approval", version: 1, ...options.telemetry }
    : undefined;
  let humanStarted: number | undefined;
  const check = () => {
    options.checkCurrent?.();
    signal.throwIfAborted();
  };
  const failure = (error: unknown, phase: "review" | "authorization"): BashGateApprovalResult => {
    const message = error instanceof Error ? error.message : String(error);
    return {
      outcome: "failure",
      message:
        options.failureMessage?.(message, phase) ??
        (phase === "review" ? `Automode reviewer failed: ${message}` : message),
    };
  };
  try {
    check();
    if (options.mode === "auto" && isAllowed()) {
      if (record) record.response = "reuse";
      return { outcome: "allow-session", authorization: "human-approved" };
    }
    if (options.review) {
      let decision;
      const started = performance.now();
      try {
        const observeResponse = record
          ? () => {
              record.returnedResponses = (record.returnedResponses ?? 0) + 1;
            }
          : undefined;
        decision = await waitForOperation(options.review(observeResponse), signal);
        if (record) record.verdict = decision.outcome;
      } catch (error) {
        if (record) {
          record.verdict = signal.aborted
            ? "cancelled"
            : error instanceof Error &&
                (error.name === "TimeoutError" || /timeout|timed out/i.test(error.message))
              ? "timeout"
              : "failure";
        }
        check();
        return failure(error, "review");
      } finally {
        if (record) record.reviewMs = performance.now() - started;
      }
      check();
      if (decision.outcome === "allow")
        return { outcome: "allow", authorization: "reviewer-approved" };
      if (options.mode === "auto" && options.hasUI) {
        const escalation = await waitForOperation(
          promptAutoModeEscalation({
            pi,
            ui,
            cwd,
            command,
            toolName,
            signal,
            isAllowed,
            rationale: decision.rationale,
            checkCurrent: check,
            sessionAllowKey: options.sessionAllowKey,
            rememberAllowance: options.rememberAllowance,
            ...(record && {
              observeDialog(choice) {
                if (choice === "shown") humanStarted = performance.now();
                else {
                  if (humanStarted !== undefined) record.humanMs = performance.now() - humanStarted;
                  record.response = choice;
                }
              },
            }),
          }),
          signal,
        );
        check();
        if (isAllowed()) return { outcome: "allow-session", authorization: "human-approved" };
        if (escalation === "allow-session")
          return { outcome: "allow-session", authorization: "human-approved" };
        if (escalation === "allow") return { outcome: "allow", authorization: "human-approved" };
      }
      return {
        outcome: "deny",
        source: "automode",
        ...(decision.rationale ? { rationale: decision.rationale } : {}),
      };
    }
    return {
      outcome: "failure",
      message: "Bash gate: automated reviewer is disabled or unavailable.",
    };
  } catch (error) {
    if (record && humanStarted !== undefined && !record.response) {
      record.response = signal.aborted ? "cancelled" : "failure";
    }
    return failure(error, "authorization");
  } finally {
    if (record) {
      if (humanStarted !== undefined) record.humanMs ??= performance.now() - humanStarted;
      recordGateTelemetry({ ...record });
    }
  }
}
