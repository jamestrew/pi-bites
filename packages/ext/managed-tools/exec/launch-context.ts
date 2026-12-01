import { accessSync, constants, statSync } from "node:fs";
import { basename, delimiter, resolve } from "node:path";
import { getAgentDir, getShellConfig, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { ToolExecutionContext } from "../tool-execution.js";

export interface ExecCommandInput {
  cmd: string;
  workdir?: string;
  shell?: string;
  stdin?: boolean;
  login?: boolean;
  yield_time_ms?: number;
  max_yield_time_ms?: number;
  max_output_tokens?: number;
}

function resolveExecutable(name: string, cwd: string): string {
  const candidates = name.includes("/")
    ? [resolve(cwd, name)]
    : (process.env.PATH ?? "/usr/bin:/bin").split(delimiter).map((dir) => resolve(cwd, dir, name));
  for (const candidate of candidates) {
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // PATH entries need not exist or be accessible.
    }
  }
  throw new Error(`Shell executable not found or not executable: ${name}`);
}

/** The actual argv, not another shell/settings lookup after approval. */
export function pinExecLaunch(
  input: ExecCommandInput,
  ctx: Pick<ToolExecutionContext, "cwd" | "isProjectTrusted">,
) {
  if (process.platform === "win32") throw new Error("exec_command requires Unix process groups");
  const cwd = resolve(ctx.cwd, input.workdir || ".");
  const requested =
    input.shell?.trim() ||
    getShellConfig(
      SettingsManager.create(ctx.cwd, getAgentDir(), {
        projectTrusted: ctx.isProjectTrusted(),
      }).getShellPath(),
    ).shell;
  // Keep the historical Bourne syntax contract when Pi is configured with fish.
  const path = resolveExecutable(basename(requested) === "fish" ? "bash" : requested, cwd);
  const { shell, args } = getShellConfig(path);
  const login = input.login ?? true;
  return {
    cmd: input.cmd,
    execution: {
      cwd,
      shell,
      argv: args.map((arg) => (login && arg === "-c" ? "-lc" : arg)),
      login,
      stdin: input.stdin ?? false,
    },
    yield_time_ms: input.yield_time_ms,
    max_yield_time_ms: input.max_yield_time_ms,
    max_output_tokens: input.max_output_tokens,
  };
}

export type PinnedExecLaunch = ReturnType<typeof pinExecLaunch>;
