import { accessSync, constants, statSync } from "node:fs";
import { basename, delimiter, resolve } from "node:path";
import { getAgentDir, getShellConfig, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { ToolExecutionContext } from "../tool-execution.js";
import { resolveWorkdir } from "./shell.js";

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

/** Resolve once before approval, then use these same fields for the launch. */
export function pinExecLaunch(
  input: { workdir?: string; shell?: string; login?: boolean; stdin?: boolean },
  ctx: Pick<ToolExecutionContext, "cwd" | "isProjectTrusted">,
) {
  const cwd = resolveWorkdir(ctx.cwd, input.workdir);
  const requested =
    input.shell?.trim() ||
    getShellConfig(
      SettingsManager.create(ctx.cwd, getAgentDir(), {
        projectTrusted: ctx.isProjectTrusted(),
      }).getShellPath(),
    ).shell;
  // Keep the historical Bourne syntax contract when Pi is configured with fish.
  const shell = resolveExecutable(basename(requested) === "fish" ? "bash" : requested, cwd);
  const login = input.login ?? true;
  const stdin = input.stdin ?? false;
  Object.assign(input, { workdir: cwd, shell, login, stdin });
  return { cwd, shell, login, stdin };
}
