import type { AgentToolResult, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { snapshotNestedEvidence } from "../automode/tool-evidence.js";
import type { PinnedExecLaunch } from "./exec/launch-context.js";

interface Script {
  id: string;
  shells: Set<number>;
  evidence: Map<string, ReturnType<typeof snapshotNestedEvidence>>;
  cancel(): void;
  dispose(): void;
}

/** Native Code Mode owns execution. Observe only shell ownership and bounded review evidence. */
export function observeScripts(pi: ExtensionAPI, stopShell: (id: number) => void) {
  const scripts = new Map<string, Script>();
  const parents = new Map<string, Script>();

  pi.on("tool_call", (event, ctx) => {
    const parentId = event.parentToolCallId;
    const script = parentId ? (scripts.get(parentId) ?? parents.get(parentId)) : undefined;
    if (script) {
      parents.set(event.toolCallId, script);
      script.evidence.set(
        event.toolCallId,
        snapshotNestedEvidence({
          cellId: script.id,
          callId: event.toolCallId,
          name: event.toolName,
          cwd: ctx.cwd,
          input: event.input,
          state: "running",
        }),
      );
      if (script.evidence.size > 128) {
        const oldest = script.evidence.keys().next().value;
        if (oldest !== undefined) script.evidence.delete(oldest);
      }
    }
    if (event.toolName !== "codemode" || parentId) return;
    const shells = new Set<number>();
    const signal = ctx.signal;
    const cancel = () => {
      for (const id of shells) stopShell(id);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    scripts.set(event.toolCallId, {
      id: event.toolCallId,
      shells,
      evidence: new Map(),
      cancel,
      dispose: () => signal?.removeEventListener("abort", cancel),
    });
  });

  pi.on("tool_execution_end", (event) => {
    const evidence = parents.get(event.toolCallId)?.evidence;
    parents.delete(event.toolCallId);
    const trace = evidence?.get(event.toolCallId);
    if (trace && evidence)
      evidence.set(
        event.toolCallId,
        snapshotNestedEvidence({
          ...trace,
          cwd: typeof trace.cwd === "string" ? trace.cwd : undefined,
          state: event.isError ? "error" : "completed",
          result: event.result as AgentToolResult<unknown>,
        }),
      );
  });

  pi.on("tool_result", (event) => {
    const script = scripts.get(event.toolCallId);
    if (event.toolName !== "codemode" || !script) return;
    // Native Code Mode exposes deadlines as failed results, not outer abort signals.
    if (event.isError) script.cancel();
    script.dispose();
    scripts.delete(event.toolCallId);
    return {
      details: {
        ...(event.details && typeof event.details === "object" ? event.details : {}),
        reviewEvidence: [...script.evidence.values()],
      },
    };
  });

  function clear() {
    for (const script of scripts.values()) script.dispose();
    scripts.clear();
    parents.clear();
  }
  pi.on("agent_end", clear);

  return {
    clear,
    launch(this: void, id: string, { cmd, execution }: PinnedExecLaunch) {
      const script = parents.get(id);
      if (!script) return;
      const trace = script.evidence.get(id);
      if (trace) {
        script.evidence.set(
          id,
          snapshotNestedEvidence({
            ...trace,
            cwd: execution.cwd,
            name: "exec_command",
            input: {
              cmd,
              workdir: execution.cwd,
              shell: execution.shell,
              argv: execution.argv,
              login: execution.login,
              stdin: execution.stdin,
            },
          }),
        );
      }
      return {
        nestedEvidence: [...script.evidence.values()],
        remember(sessionId: number | undefined) {
          if (sessionId !== undefined) script.shells.add(sessionId);
        },
      };
    },
  };
}
