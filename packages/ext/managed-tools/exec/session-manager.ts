import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants } from "node:os";
import { getShellConfig } from "@earendil-works/pi-coding-agent";
import { createPipeOutputNormalizer, truncateToTail } from "./output.js";
import { makeExecResult, makeSnapshotSince } from "./results.js";
import { registerAbortHandler, waitForExitOrDeadline } from "./wait.js";
import { clampExecYieldTime, clampWriteYieldTime, resolveWorkdir } from "./shell.js";

export interface UnifiedExecResult {
  chunk_id: string;
  wall_time_seconds: number;
  output: string;
  exit_code?: number | undefined;
  session_id?: number | undefined;
  original_token_count?: number | undefined;
}
export interface ExecCommandInput {
  cmd: string;
  workdir?: string | undefined;
  shell?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  stdin?: boolean | undefined;
  login?: boolean | undefined;
  yield_time_ms?: number | undefined;
  max_yield_time_ms?: number | undefined;
  max_output_tokens?: number | undefined;
}
export interface WriteStdinInput {
  session_id: number;
  chars?: string | undefined;
  stop?: boolean | undefined;
  end_stdin?: boolean | undefined;
  yield_time_ms?: number | undefined;
  max_output_tokens?: number | undefined;
}
export interface ExecSessionManagerOptions {
  env?: NodeJS.ProcessEnv | undefined;
  minEmptyWriteYieldTimeMs?: number | undefined;
  minNonInteractiveExecYieldTimeMs?: number | undefined;
  maxEmptyWriteYieldTimeMs?: number | undefined;
  maxSessionBufferChars?: number | undefined;
}
export type ExecSessionUpdateCallback = (result: UnifiedExecResult) => void;
interface Session {
  id: number;
  command: string;
  child: ChildProcess;
  buffer: string;
  bufferStartOffset: number;
  emittedOffset: number;
  exitCode: number | undefined;
  listeners: Set<() => void>;
  terminating: boolean;
  failure?: Error;
  closed: Promise<void>;
  killTimer?: ReturnType<typeof setTimeout>;
}
export type ExecSessionManager = ReturnType<typeof createExecSessionManager>;

/** Pipes only. Each manager owns its process groups; no live state is restored from history. */
export function createExecSessionManager(options: ExecSessionManagerOptions = {}) {
  let shutdown = false;
  const baseEnv = { ...(options.env ?? process.env) };
  const sessions = new Map<number, Session>();
  const commands = new Map<number, string>();
  const completed = new Map<number, number>();
  const groups = new Set<Session>();
  const limit = Math.min(1024 * 1024, Math.max(1024, options.maxSessionBufferChars ?? 1024 * 1024));
  function remember<T>(map: Map<number, T>, id: number, value: T, maximum: number) {
    map.set(id, value);
    const oldest = map.keys().next().value;
    if (map.size > maximum && oldest !== undefined) map.delete(oldest);
  }
  function kill(session: Session, signal: NodeJS.Signals) {
    const pid = session.child.pid;
    if (!pid) return false;
    try {
      process.kill(-pid, signal);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      return false;
    }
  }
  function terminate(session: Session) {
    if (session.terminating) return;
    session.terminating = true;
    if (!kill(session, "SIGTERM")) {
      groups.delete(session);
      return;
    }
    session.killTimer = setTimeout(() => {
      kill(session, "SIGKILL");
      groups.delete(session);
    }, 2000);
    session.killTimer.unref();
  }
  function result(session: Session, elapsed: number, tokens?: number) {
    const value = makeExecResult(session, elapsed, tokens);
    if (value.exit_code !== undefined) sessions.delete(session.id);
    return value;
  }
  async function collect(
    session: Session,
    wait: number,
    signal?: AbortSignal,
    update?: ExecSessionUpdateCallback,
    tokens?: number,
  ) {
    const baseline = session.emittedOffset;
    update?.(makeSnapshotSince(session, 0, baseline, tokens));
    const elapsed = await waitForExitOrDeadline(
      session,
      wait,
      signal,
      update ? (ms) => update(makeSnapshotSince(session, ms, baseline, tokens)) : undefined,
    );
    signal?.throwIfAborted();
    if (session.failure) {
      sessions.delete(session.id);
      throw session.failure;
    }
    return result(session, elapsed, tokens);
  }
  async function clear() {
    const owned = [...groups];
    for (const session of owned) terminate(session);
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(owned.map((session) => session.closed)),
      new Promise((resolve) => {
        timer = setTimeout(resolve, 2100);
      }),
    ]);
    clearTimeout(timer);
    for (const session of owned) {
      if (groups.has(session)) kill(session, "SIGKILL");
      clearTimeout(session.killTimer);
      session.child.stdout?.destroy();
      session.child.stderr?.destroy();
      session.child.stdin?.destroy();
      groups.delete(session);
    }
    sessions.clear();
    commands.clear();
    completed.clear();
  }
  return {
    async exec(
      input: ExecCommandInput,
      cwd: string,
      signal?: AbortSignal,
      update?: ExecSessionUpdateCallback,
    ) {
      if (shutdown) throw new Error("exec manager is shut down");
      signal?.throwIfAborted();
      if (process.platform === "win32")
        throw new Error("exec_command requires Unix process groups");
      if (groups.size >= 64)
        throw new Error(
          "exec_command has reached its 64 owned-process limit; stop a session first",
        );
      const config = getShellConfig(input.shell);
      const args = [...config.args];
      if (input.login !== false && args.includes("-c")) args[args.indexOf("-c")] = "-lc";
      const stdinCommand = config.commandTransport === "stdin";
      if (!stdinCommand) args.push(input.cmd);
      const child = spawn(config.shell, args, {
        cwd: resolveWorkdir(cwd, input.workdir),
        env: { ...baseEnv, ...input.env },
        detached: true,
        stdio: [input.stdin || stdinCommand ? "pipe" : "ignore", "pipe", "pipe"],
      });
      // IDs saved in Code Mode store must not alias a new process after reload.
      let id: number;
      do {
        id = randomBytes(6).readUIntBE(0, 6);
      } while (commands.has(id));
      const session: Session = {
        id,
        command: input.cmd,
        child,
        buffer: "",
        bufferStartOffset: 0,
        emittedOffset: 0,
        exitCode: undefined,
        listeners: new Set(),
        terminating: false,
        closed: Promise.resolve(),
      };
      groups.add(session);
      sessions.set(session.id, session);
      remember(commands, session.id, session.command, 256);
      function append(text: string) {
        if (!text) return;
        const bounded = truncateToTail(session.buffer + text, limit);
        session.buffer = bounded.output;
        session.bufferStartOffset += bounded.removed;
      }
      const normalizers = [child.stdout, child.stderr].map((stream) => {
        const normalizer = createPipeOutputNormalizer();
        stream?.setEncoding("utf8");
        stream?.on("data", (text: string) => append(normalizer.write(text)));
        return normalizer;
      });
      // Ignore EPIPE from a process that exits without reading its optional stdin.
      child.stdin?.on("error", () => {});
      let finish!: () => void;
      session.closed = new Promise<void>((resolve) => {
        finish = resolve;
      });
      let exitTimer: ReturnType<typeof setTimeout> | undefined;
      let finished = false;
      const finalize = (code: number | null, sig: NodeJS.Signals | null) => {
        if (finished) return;
        finished = true;
        clearTimeout(exitTimer);
        normalizers.forEach((normalizer) => append(normalizer.end()));
        session.exitCode = code ?? (sig ? 128 + constants.signals[sig] : 1);
        remember(completed, session.id, session.exitCode, 32);
        const oldCompleted = [...sessions.values()].filter((s) => s.exitCode !== undefined);
        const oldest = oldCompleted[0];
        if (oldCompleted.length > 32 && oldest) sessions.delete(oldest.id);
        for (const listener of session.listeners) listener();
        finish();
      };
      child.once("error", (error) => {
        session.failure = error;
        finalize(1, null);
        groups.delete(session);
      });
      child.once("exit", (code, sig) => {
        // A shell exiting must not leave background descendants or inherited pipes alive.
        terminate(session);
        exitTimer = setTimeout(() => {
          child.stdout?.destroy();
          child.stderr?.destroy();
          finalize(code, sig);
        }, 100);
        exitTimer.unref();
      });
      child.once("close", (code, sig) => finalize(code, sig));
      if (stdinCommand && child.stdin) {
        child.stdin.write(`${input.cmd}\n`);
        if (!input.stdin) child.stdin.end();
      }
      const removeAbort = registerAbortHandler(signal, () => terminate(session));
      try {
        return await collect(
          session,
          clampExecYieldTime(
            input.yield_time_ms,
            10000,
            !!input.stdin,
            options.minNonInteractiveExecYieldTimeMs ?? 250,
            input.max_yield_time_ms,
          ),
          signal,
          update,
          input.max_output_tokens,
        );
      } finally {
        removeAbort();
      }
    },
    async write(input: WriteStdinInput, signal?: AbortSignal, update?: ExecSessionUpdateCallback) {
      if (shutdown) throw new Error("exec manager is shut down");
      signal?.throwIfAborted();
      const session = sessions.get(input.session_id);
      if (!session) {
        const code = completed.get(input.session_id);
        throw new Error(
          code === undefined
            ? `Unknown process id ${input.session_id}`
            : `Process id ${input.session_id} already completed with exit code ${code}`,
        );
      }
      if (input.stop && (input.chars || input.end_stdin))
        throw new Error("stop cannot be combined with stdin input");
      if (input.stop) terminate(session);
      else if (input.chars?.length || input.end_stdin) {
        const stdin = session.child.stdin;
        if (!stdin || stdin.destroyed || stdin.writableEnded)
          throw new Error("stdin is closed; launch exec_command with stdin=true to opt in");
        if (stdin.writableLength + Buffer.byteLength(input.chars ?? "") > 64 * 1024)
          throw new Error("write_stdin pending input exceeds 64 KiB");
        if (input.chars) stdin.write(input.chars);
        if (input.end_stdin) stdin.end();
      }
      return await collect(
        session,
        input.stop
          ? 2200
          : clampWriteYieldTime(
              input.yield_time_ms,
              input.chars?.length ? 250 : 5000,
              !input.chars?.length,
              options.minEmptyWriteYieldTimeMs ?? 5000,
              options.maxEmptyWriteYieldTimeMs ?? 300000,
            ),
        signal,
        update,
        input.max_output_tokens,
      );
    },
    hasSession: (id: number) => sessions.has(id),
    getSessionCommand: (id: number) => commands.get(id),
    terminateSession(id: number) {
      const session = sessions.get(id);
      if (!session || session.exitCode !== undefined || session.terminating) return false;
      terminate(session);
      return true;
    },
    clear,
    async shutdown() {
      shutdown = true;
      await clear();
    },
  };
}
