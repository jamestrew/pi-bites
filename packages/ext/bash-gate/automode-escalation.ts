import type { ApprovalRecord } from "./telemetry.js";
import { withApprovalDialog } from "./pending.js";
import { randomUUID } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

export async function exportBlockedCommand(command: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), `pi-bash-gate-${process.pid}-`));
  const path = join(directory, "blocked-command.sh");
  await writeFile(path, `${command}\n`, { encoding: "utf8", mode: 0o600 });
  return path;
}

interface AutoModeEscalationOptions {
  pi: Pick<ExtensionAPI, "events">;
  ui: Pick<ExtensionContext["ui"], "select" | "notify">;
  cwd: string;
  command: string;
  toolName?: "bash" | "exec_command";
  rationale?: string;
  signal?: AbortSignal;
  isAllowed?: () => boolean;
  checkCurrent?: () => void;
  sessionAllowKey?: string;
  observeDialog?: (choice: "shown" | NonNullable<ApprovalRecord["response"]>) => void;
  rememberAllowance?: () => void;
}

export async function promptAutoModeEscalation({
  pi,
  ui,
  cwd,
  command,
  toolName,
  rationale,
  signal,
  isAllowed,
  checkCurrent,
  sessionAllowKey,
  rememberAllowance,
  observeDialog,
}: AutoModeEscalationOptions): Promise<"allow" | "allow-session" | "deny"> {
  return withApprovalDialog(pi.events, signal, async () => {
    checkCurrent?.();
    if (isAllowed?.()) {
      observeDialog?.("reuse");
      return "allow";
    }
    const waitId = randomUUID();
    pi.events.emit("bites:bash_gate", { cwd, command, toolName, requiresHuman: true, waitId });
    try {
      const prompt = `🤖 Automode denied this command${rationale ? `: ${rationale}` : "."}\n${command}`;

      const allowSession = `Allow for session ("${sessionAllowKey}")`;
      observeDialog?.("shown");
      const choice = await ui.select(
        prompt,
        ["Allow once", ...(rememberAllowance ? [allowSession] : []), "Export command", "Deny"],
        { signal, blockedKind: "permission" },
      );
      signal?.throwIfAborted();
      checkCurrent?.();

      if (rememberAllowance && choice === allowSession) {
        rememberAllowance();
        observeDialog?.("allow-session");
        return "allow-session";
      }
      if (choice === "Allow once") {
        observeDialog?.("allow-once");
        return "allow";
      }
      observeDialog?.(choice === undefined ? "cancelled" : "deny");
      if (choice === "Export command") {
        try {
          ui.notify(await exportBlockedCommand(command), "info");
        } catch (error) {
          ui.notify(`Could not export command: ${String(error)}`, "error");
        }
      }
      return "deny";
    } catch (error) {
      observeDialog?.(signal?.aborted ? "cancelled" : "failure");
      try {
        ui.notify(`Automode escalation failed closed: ${String(error)}`, "error");
      } catch {}
      return "deny";
    } finally {
      pi.events.emit("bites:bash_gate_resolved", {
        cwd,
        command,
        toolName,
        requiresHuman: true,
        waitId,
      });
    }
  });
}
