import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, vi } from "vitest";
import {
  InMemoryCredentialStore,
  createAssistantMessageEventStream,
  getCurrentSystemMessage,
  getCurrentTools,
  getSystemMessageText,
  type AssistantMessage,
  type StreamFunction,
} from "@earendil-works/pi-ai";
import {
  createAgentSession,
  createCodemodeExtension,
  createToolSearchExtension,
  type ExtensionContext,
  type ExtensionFactory,
  type ExtensionUIContext,
  type FileEntry,
  type ToolDefinition,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import registerManagedTools from "../index.js";
import registerBashGate from "../../bash-gate/index.js";
import type { CommandAuthorizationRequest, BashGateController } from "../../bash-gate/index.js";
import type { BitesConfig } from "../../config.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
function response(
  model: Parameters<StreamFunction>[0],
  content: AssistantMessage["content"],
  stopReason: "stop" | "toolUse",
) {
  const stream = createAssistantMessageEventStream();
  const message: AssistantMessage = {
    role: "assistant",
    content,
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp: Date.now(),
  };
  queueMicrotask(() => {
    stream.push({ type: "done", reason: stopReason, message });
    stream.end(message);
  });
  return stream;
}
export async function setup(
  selected?: string[],
  options: {
    model?: string;
    codemodeMode?: "on" | "only";
    config?: BitesConfig;
    defaultTools?: string[];
    useManagedDefaults?: boolean;
    diskSettings?: boolean;
    explicitTools?: string[];
    excludeTools?: string[];
    noTools?: "all" | "builtin";
    persist?: boolean;
    sessionFile?: string;
    entries?: FileEntry[];
    skills?: Record<string, string>;
    extensionTools?: ToolDefinition[];
    extensionFactories?: ExtensionFactory[];
    gate?: boolean;
    onAuthorization?: (request: CommandAuthorizationRequest) => void;
  } = {},
) {
  const config = { current: options.config ?? {} };
  const explicitTools = options.explicitTools ?? selected;
  const ui = {
    select: vi.fn(async () => "Allow once" as string | undefined),
    notify: vi.fn(),
    setStatus: vi.fn(),
    input: vi.fn(),
  };
  let captured: ExtensionContext | undefined;
  let setTools: (names: string[]) => void;
  const saved = options.sessionFile ? SessionManager.open(options.sessionFile) : undefined;
  const cwd = saved?.getCwd() ?? mkdtempSync(join(tmpdir(), "managed-tools-"));
  const additionalSkillPaths = Object.entries(options.skills ?? {}).map(([name, content]) => {
    const dir = join(cwd, ".pi", "skills", name);
    const file = join(dir, "SKILL.md");
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, content);
    return file;
  });
  const runtime = await ModelRuntime.create({
    allowModelNetwork: false,
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
  });
  runtime.registerProvider("native-test", {
    api: "openai-responses",
    apiKey: "test",
    authHeader: true,
    baseUrl: "http://localhost",
    models: ["gpt-6.1-sol", "claude", "text-only"].map((id) => ({
      id,
      name: id,
      reasoning: false,
      input: id === "text-only" ? ["text"] : ["text", "image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 200000,
      maxTokens: 100,
    })),
  });
  const settings = {
    compaction: { enabled: false },
    retry: { enabled: false },
    codemode: { mode: options.codemodeMode ?? ("only" as const) },
    defaultTools: options.defaultTools ?? [
      "edit",
      "write",
      "codemode",
      "exec_command",
      "write_stdin",
      "web_run",
      "view_image",
    ],
  };
  const writeSettings = (defaultTools: string[]) =>
    writeFileSync(join(cwd, "settings.json"), JSON.stringify({ ...settings, defaultTools }));
  if (options.diskSettings) writeSettings(settings.defaultTools);
  const settingsManager = options.diskSettings
    ? SettingsManager.create(cwd, cwd)
    : SettingsManager.inMemory({
        ...settings,
        defaultTools: options.useManagedDefaults ? options.defaultTools : settings.defaultTools,
      });
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir: cwd,
    noExtensions: true,
    noSkills: true,
    additionalSkillPaths,
    noContextFiles: true,
    settingsManager,
    extensionFactories: [
      createToolSearchExtension(),
      (pi) => {
        for (const tool of options.extensionTools ?? []) pi.registerTool(tool);
        setTools = pi.setActiveTools;
        pi.on("session_start", (_e, ctx) => {
          captured = ctx;
        });
        const gate: BashGateController | undefined = options.onAuthorization
          ? {
              manageExecCommand() {},
              isYolo: () => false,
              getMode: () => "auto",
              captureSession: () => ({
                async authorize(request, launch) {
                  options.onAuthorization!(request);
                  return await launch();
                },
              }),
            }
          : options.gate
            ? registerBashGate(pi, config, {
                setMode() {},
                review: async () => ({
                  outcome: "deny",
                  risk_level: "high",
                  user_authorization: "low",
                  rationale: "Fixture requires user approval",
                }),
              })
            : undefined;
        registerManagedTools(pi, gate, explicitTools, { useDefaults: options.useManagedDefaults });
      },
      createCodemodeExtension(),
      ...(options.extensionFactories ?? []),
    ],
  });
  await loader.reload();
  const { session } = await createAgentSession({
    cwd,
    agentDir: cwd,
    modelRuntime: runtime,
    model: runtime.getModel("native-test", options.model ?? "gpt-6.1-sol")!,
    resourceLoader: loader,
    sessionManager:
      saved ??
      (options.persist
        ? SessionManager.create(cwd, join(cwd, "sessions"))
        : SessionManager.inMemory(cwd, {}, options.entries)),
    settingsManager,
    ...(explicitTools ? { tools: explicitTools } : {}),
    ...(options.excludeTools ? { excludeTools: options.excludeTools } : {}),
    ...(options.noTools ? { noTools: options.noTools } : {}),
  });
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    session.dispose();
  }
  cleanup.push(async () => {
    await close();
    if (!saved) rmSync(cwd, { recursive: true, force: true });
  });
  await session.bindExtensions({
    ...(options.gate ? { uiContext: ui as unknown as ExtensionUIContext } : {}),
    onError(error) {
      throw new Error(error.error);
    },
  });
  const events: any[] = [];
  session.subscribe((event) => events.push(event));
  let seq = 0;
  const declarations: string[][] = [];
  const systemPrompts: string[] = [];
  async function call(name: string, args: import("@earendil-works/pi-ai").JsonObject) {
    const id = `script-${++seq}`;
    let turns = 0;
    session.agent.streamFunction = (model, context) => {
      declarations.push(getCurrentTools(context.messages).map((tool) => tool.name));
      const system = getCurrentSystemMessage(context.messages);
      systemPrompts.push(system ? getSystemMessageText(system) : "");
      return turns++ === 0
        ? response(model, [{ type: "toolCall", id, name, arguments: args }], "toolUse")
        : response(model, [{ type: "text", text: "done" }], "stop");
    };
    await session.prompt("run");
    const end = events.find((e) => e.type === "tool_execution_end" && e.toolCallId === id);
    expect(end).toBeDefined();
    return end;
  }
  const run = (code: string) => call("codemode", { code });
  return {
    session,
    close,
    run,
    call,
    events,
    declarations,
    systemPrompts,
    writeSettings,
    cwd,
    runtime,
    config,
    ui,
    setTools: (names: string[]) => setTools(names),
    getContext: () => captured!,
  };
}
export const textOf = (event: any) =>
  event.result.content
    .filter((c: any) => c.type === "text")
    .map((c: any) => c.text)
    .join("\n");
