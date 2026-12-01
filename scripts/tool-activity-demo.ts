/** Offline TUI demo for the installed pi-bites extension. */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI): void {
  let step = 0;
  pi.registerProvider("tool-folding-demo", {
    api: "openai-completions",
    apiKey: "offline-demo",
    baseUrl: "http://localhost",
    models: [
      {
        id: "fixture",
        name: "Tool folding demo",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 16_000,
        maxTokens: 1_024,
      },
    ],
    streamSimple(model) {
      const phase = step++ % 3;
      const paths =
        phase === 0
          ? ["README.md", "package.json", "CONTEXT.md", "missing-for-tool-folding-demo.txt"]
          : phase === 1
            ? ["tsconfig.json"]
            : [];
      const message: AssistantMessage = {
        role: "assistant",
        content: [
          {
            type: "text",
            text: [
              "I'll read three project files and one deliberately missing file.",
              "Now a separate call to read the TypeScript config.",
              "Done. The missing file was intentional.",
            ][phase]!,
          },
        ],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: paths.length ? "toolUse" : "stop",
        timestamp: Date.now(),
      };

      const stream = createAssistantMessageEventStream();
      void (async () => {
        stream.push({ type: "start", partial: message });
        for (const path of paths) {
          const toolCall = {
            type: "toolCall" as const,
            id: randomUUID(),
            name: "read",
            arguments: { path, limit: 8 },
          };
          const contentIndex = message.content.push(toolCall) - 1;
          stream.push({ type: "toolcall_end", contentIndex, toolCall, partial: message });
          await new Promise((resolve) => setTimeout(resolve, 350));
        }
        stream.push({ type: "done", reason: paths.length ? "toolUse" : "stop", message });
        stream.end(message);
      })();
      return stream;
    },
  });
}

if (import.meta.main) {
  const directory = mkdtempSync(join(tmpdir(), "pi-tool-activity-"));
  try {
    const agent = join(directory, "agent");
    mkdirSync(agent);
    writeFileSync(
      join(agent, "pi-bites.json"),
      JSON.stringify({
        toolActivity: { enabled: true },
        disable: ["bashGate", "autoMode", "notifications", "sessionTracker", "ponytail"],
      }),
    );
    for (const name of ["README.md", "package.json", "CONTEXT.md", "tsconfig.json"]) {
      writeFileSync(join(directory, name), `Fixture output from ${name}\n`);
    }

    const env: NodeJS.ProcessEnv = { ...process.env, PI_CODING_AGENT_DIR: agent };
    delete env.PI_PACKAGE_DIR;
    const pi = fileURLToPath(new URL("../node_modules/.bin/pi", import.meta.url));
    const extension = fileURLToPath(new URL("../packages/ext/index.ts", import.meta.url));
    const demo = spawnSync(
      pi,
      [
        "--offline",
        "--no-session",
        "--no-approve",
        "--no-mcp",
        "-nc",
        "-ns",
        "-np",
        "--no-themes",
        "-ne",
        "-e",
        extension,
        "-e",
        fileURLToPath(import.meta.url),
        "--provider",
        "tool-folding-demo",
        "--model",
        "fixture",
        "--tools",
        "read",
        "Show progressive tool folding",
      ],
      { cwd: directory, env, stdio: "inherit" },
    );
    if (demo.error) throw demo.error;
    process.exitCode = demo.status ?? 1;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
