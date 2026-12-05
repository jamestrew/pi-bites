import type { BitesConfig } from "./config.js";
import { afterEach, describe, expect, test, vi } from "vitest";

const registerModules = [
  "./bash-gate/index.js",
  "./statusline.js",
  "./footer/index.js",
  "./token-count/index.js",
  "./usage-dashboard.js",
  "./context.js",
  "./tools.js",
  "./file-search/index.js",
  "./notifications.js",
  "./auto-compaction.js",
  "./automode/index.js",
  "./prompt-normalization/index.js",
  "./spotme/index.js",
  "./inline-references/index.js",
  "./session-tracker/index.js",
  "./subagents/index.js",
  "./ponytail/index.js",
  "./view/index.js",
  "./codex-adapter/index.js",
] as const;

type RegisterModule = (typeof registerModules)[number];

async function loadExtension(
  options: {
    disable?: BitesConfig["disable"];
    argv?: string[];
    subagent?: string;
    realCodex?: boolean;
  } = {},
) {
  vi.resetModules();

  const registerSpies = new Map<RegisterModule, ReturnType<typeof vi.fn>>();
  const previewPonytailPrompt = vi.fn((prompt: string) => `ponytail:${prompt}`);
  const previewCodexPrompt = vi.fn((prompt: string) => `codex:${prompt}`);
  const autoMode = { isEnabled: vi.fn(() => false), getMode: () => "auto", review: vi.fn() };
  const bashGate = {
    manageExecCommand: vi.fn(),
    isYolo: vi.fn(() => false),
    captureSession: vi.fn(),
  };
  if (options.realCodex) vi.doUnmock("./codex-adapter/index.js");
  for (const modulePath of registerModules) {
    if (modulePath === "./codex-adapter/index.js" && options.realCodex) continue;
    const spy = vi.fn();
    if (modulePath === "./bash-gate/index.js") spy.mockReturnValue(bashGate);
    if (modulePath === "./ponytail/index.js") spy.mockReturnValue(previewPonytailPrompt);
    if (modulePath === "./codex-adapter/index.js")
      spy.mockReturnValue({ previewPrompt: previewCodexPrompt, getAllowedTools: vi.fn(() => []) });
    if (modulePath === "./automode/index.js") spy.mockReturnValue(autoMode);
    registerSpies.set(modulePath, spy);
    if (modulePath === "./subagents/index.js") {
      spy.mockReturnValue({
        registerTools: vi.fn(),
        capture: vi.fn(),
        renderers: vi.fn(),
      });
      vi.doMock(modulePath, () => ({ createSubagents: spy }));
    } else vi.doMock(modulePath, () => ({ default: spy }));
  }

  vi.doUnmock("@earendil-works/pi-coding-agent");

  const loadConfig = vi.fn(
    (_cwd: string, _warn?: (message: string) => void): BitesConfig =>
      options.disable ? { disable: options.disable } : {},
  );
  const registerBitesCommands = vi.fn();
  vi.doMock("./config.js", () => ({
    loadConfig,
  }));
  vi.doMock("./config-ui.js", () => ({ registerBitesCommands }));

  const originalArgv = process.argv;
  process.argv = [originalArgv[0] ?? "bun", originalArgv[1] ?? "pi", ...(options.argv ?? [])];

  const { default: registerExtension } = await import("./index.js");
  const handlers = new Map<string, Array<(event: any, ctx: any) => unknown>>();
  let activeTools = ["read", "bash", "edit", "write", "custom"];
  const allTools = new Map<string, { name: string; defaultActive?: boolean }>(
    activeTools.map((name) => [name, { name }]),
  );
  const pi = {
    getAllTools: () => [...allTools.values()],
    getSettings: () => ({}),
    on: vi.fn((name: string, handler: (event: any, ctx: any) => unknown) => {
      const registered = handlers.get(name) ?? [];
      registered.push(handler);
      handlers.set(name, registered);
    }),
    registerCommand: vi.fn(),
    registerTool: vi.fn((tool: { name: string; defaultActive?: boolean }) => {
      allTools.set(tool.name, tool);
      if (tool.defaultActive !== false && !activeTools.includes(tool.name))
        activeTools.push(tool.name);
    }),
    registerMarkdownTransformer: vi.fn(),
    appendEntry: vi.fn(),
    sendMessage: vi.fn(),
    getActiveTools: vi.fn(() => activeTools),
    setActiveTools: vi.fn((tools: string[]) => {
      activeTools = tools;
    }),
  };
  if (options.subagent) {
    const { runAsSubagent } = await import("./subagents/subagent-context.js");
    await runAsSubagent(options.subagent, () => registerExtension(pi as never));
  } else {
    await registerExtension(pi as never);
  }

  return {
    pi,
    registerSpies,
    previewPonytailPrompt,
    previewCodexPrompt,
    bashGate,
    handlers,
    getActiveTools: () => activeTools,
    loadConfig,
    registerBitesCommands,
    restoreArgv: () => {
      process.argv = originalArgv;
    },
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("extension entrypoint", () => {
  test("default registers in normal interactive sessions", async () => {
    const loaded = await loadExtension();
    try {
      expect(loaded.registerSpies.get("./footer/index.js")).toHaveBeenCalledTimes(1);
      expect(loaded.registerSpies.get("./tools.js")).toHaveBeenCalledTimes(1);
      expect(loaded.registerSpies.get("./session-tracker/index.js")).toHaveBeenCalledWith(
        loaded.pi,
        expect.any(Object),
        expect.objectContaining({ isEnabled: expect.any(Function) }),
      );
      expect(loaded.registerSpies.get("./subagents/index.js")).toHaveBeenCalledWith(
        loaded.pi,
        expect.objectContaining({ isEnabled: expect.any(Function) }),
        loaded.bashGate,
        expect.any(Function),
        expect.any(Function),
        { fleetUI: true },
      );
      expect(loaded.registerSpies.get("./ponytail/index.js")).toHaveBeenCalledTimes(1);
      expect(loaded.registerSpies.get("./codex-adapter/index.js")).toHaveBeenCalledWith(
        loaded.pi,
        expect.any(Object),
        loaded.bashGate,
        { tools: undefined, noTools: undefined },
      );
      expect(loaded.registerSpies.get("./context.js")).toHaveBeenCalledWith(
        loaded.pi,
        expect.any(Function),
        undefined,
      );
      const preview = loaded.registerSpies.get("./context.js")?.mock.calls[0]?.[1];
      expect(
        preview("base", {
          model: { provider: "openai-codex" },
          getSystemPromptOptions: () => ({ cwd: "/tmp" }),
        }),
      ).toBe("ponytail:codex:base");
      expect(loaded.registerBitesCommands).toHaveBeenCalledTimes(1);
    } finally {
      loaded.restoreArgv();
    }
  });

  test("omits terminal UI but keeps tools and status in a T3 RPC session", async () => {
    vi.stubEnv("T3_PI_MCP_EXTENSION_PATH", "/tmp/t3-bridge.ts");
    const loaded = await loadExtension({ argv: ["--mode", "rpc"] });
    try {
      for (const module of [
        "./session-tracker/index.js",
        "./footer/index.js",
        "./usage-dashboard.js",
        "./file-search/index.js",
        "./context.js",
      ] as const) {
        expect(loaded.registerSpies.get(module)).not.toHaveBeenCalled();
      }
      expect(loaded.registerBitesCommands).not.toHaveBeenCalled();
      for (const module of [
        "./statusline.js",
        "./token-count/index.js",
        "./automode/index.js",
        "./bash-gate/index.js",
        "./tools.js",
      ] as const) {
        expect(loaded.registerSpies.get(module)).toHaveBeenCalledTimes(1);
      }
      expect(loaded.registerSpies.get("./inline-references/index.js")).toHaveBeenCalledWith(
        loaded.pi,
        { files: true, skillsAndPrompts: true, terminalUI: false },
      );
      const subagents = loaded.registerSpies.get("./subagents/index.js")!;
      expect(subagents.mock.calls[0]?.[5]).toEqual({ fleetUI: false });
      expect(subagents.mock.results[0]?.value.registerTools).toHaveBeenCalledTimes(1);
    } finally {
      loaded.restoreArgv();
    }
  });

  test("refreshes shared subagent config on session start/reload without stale context access", async () => {
    const loaded = await loadExtension();
    const notify = vi.fn();
    const configs: BitesConfig[] = [{ subagents: { maxConcurrent: 1, fleetView: false } }, {}];
    loaded.loadConfig.mockImplementation(() => configs.shift()!);
    const getSettings = loaded.registerSpies.get("./subagents/index.js")!.mock.calls[0]![4];
    const ctx = { cwd: "/project", hasUI: true, ui: { notify } };
    try {
      for (const handler of loaded.handlers.get("session_start") ?? []) await handler({}, ctx);
      expect(getSettings()).toEqual({ maxConcurrent: 1, fleetView: false });
      expect(notify).not.toHaveBeenCalled();
      for (const key of Object.keys(ctx))
        Object.defineProperty(ctx, key, {
          get() {
            throw new Error("stale ctx");
          },
        });
      expect(getSettings()).toEqual({ maxConcurrent: 1, fleetView: false });
      for (const handler of loaded.handlers.get("session_start") ?? [])
        await handler({ reason: "reload" }, { cwd: "/project", hasUI: false });
      expect(getSettings()).toEqual({});
    } finally {
      loaded.restoreArgv();
    }
  });

  test("subagents load shared tools and behavior without recursive features", async () => {
    const loaded = await loadExtension({ subagent: "general" });
    try {
      expect(loaded.registerSpies.get("./bash-gate/index.js")).toHaveBeenCalledTimes(1);
      expect(loaded.registerSpies.get("./tools.js")).toHaveBeenCalledTimes(1);
      expect(loaded.registerSpies.get("./auto-compaction.js")).toHaveBeenCalledTimes(1);
      expect(loaded.registerSpies.get("./subagents/index.js")).not.toHaveBeenCalled();
    } finally {
      loaded.restoreArgv();
    }
  });

  test("can disable tracker without disabling unrelated extensions", async () => {
    const loaded = await loadExtension({ disable: ["sessionTracker"] });
    try {
      expect(loaded.registerSpies.get("./session-tracker/index.js")).not.toHaveBeenCalled();
      expect(loaded.registerSpies.get("./footer/index.js")).toHaveBeenCalledTimes(1);
      expect(loaded.registerSpies.get("./tools.js")).toHaveBeenCalledTimes(1);
    } finally {
      loaded.restoreArgv();
    }
  });

  test.each([
    ["skillPromptReferences", true, false],
    ["atMentionContext", false, true],
  ] as const)(
    "can disable %s independently within inline references",
    async (name, files, skillsAndPrompts) => {
      const loaded = await loadExtension({ disable: [name] });
      try {
        expect(loaded.registerSpies.get("./inline-references/index.js")).toHaveBeenCalledWith(
          loaded.pi,
          { files, skillsAndPrompts, terminalUI: true },
        );
      } finally {
        loaded.restoreArgv();
      }
    },
  );

  test.each(["--print", "-p"])("registers subagents in %s mode", async (flag) => {
    const loaded = await loadExtension({ argv: [flag] });
    try {
      expect(loaded.registerSpies.get("./subagents/index.js")).toHaveBeenCalledTimes(1);
      expect(loaded.registerSpies.get("./footer/index.js")).not.toHaveBeenCalled();
    } finally {
      loaded.restoreArgv();
    }
  });

  test("can disable subagents without disabling unrelated extensions", async () => {
    const loaded = await loadExtension({ disable: ["subagents"], argv: ["--print"] });
    try {
      expect(loaded.registerSpies.get("./subagents/index.js")).not.toHaveBeenCalled();
      expect(loaded.registerSpies.get("./tools.js")).toHaveBeenCalledTimes(1);
    } finally {
      loaded.restoreArgv();
    }
  });

  test("can disable the Codex adapter without disabling unrelated extensions", async () => {
    const loaded = await loadExtension({ disable: ["codexAdapter"] });
    try {
      expect(loaded.registerSpies.get("./codex-adapter/index.js")).not.toHaveBeenCalled();
      expect(loaded.registerSpies.get("./tools.js")).toHaveBeenCalledTimes(1);
    } finally {
      loaded.restoreArgv();
    }
  });

  test("assembled adapter follows model scope without clobbering unrelated tools", async () => {
    const loaded = await loadExtension({ realCodex: true });
    const ctx = {
      cwd: process.cwd(),
      model: {
        id: "gpt-6",
        provider: "openai-codex",
        api: "openai-codex-responses",
        input: ["text", "image"],
      },
      ui: { notify: vi.fn() },
      sessionManager: { getSessionId: () => "assembled-session", getBranch: () => [] },
      modelRegistry: {},
      isProjectTrusted: () => true,
    };
    try {
      for (const handler of loaded.handlers.get("session_start") ?? []) await handler({}, ctx);
      const registeredTool = (name: string) =>
        loaded.pi.registerTool.mock.calls.find(([tool]) => tool.name === name)?.[0] as
          | { exposure?: string }
          | undefined;
      expect(registeredTool("codemode")?.exposure).toBe("model-only");
      expect(loaded.getActiveTools()).toEqual(["codemode", "custom"]);
      for (const handler of loaded.handlers.get("model_select") ?? [])
        await handler(
          {},
          { ...ctx, model: { ...ctx.model, id: "gpt-5.6", provider: "work-provider" } },
        );
      expect(loaded.getActiveTools()).toEqual(["codemode", "custom"]);
      for (const handler of loaded.handlers.get("model_select") ?? [])
        await handler(
          {},
          { ...ctx, model: { ...ctx.model, id: "claude", provider: "work-provider" } },
        );
      expect(loaded.getActiveTools()).toEqual([
        "read",
        "bash",
        "edit",
        "write",
        "custom",
        "codemode",
      ]);
    } finally {
      for (const handler of loaded.handlers.get("session_shutdown") ?? [])
        await handler({ reason: "quit" }, ctx);
      loaded.restoreArgv();
    }
  });

  test("assembled subagent loads adapter tools without parent-only features", async () => {
    const loaded = await loadExtension({ subagent: "general", realCodex: true });
    try {
      expect(loaded.pi.registerTool.mock.calls.map(([tool]) => tool.name)).toEqual([
        "exec_command",
        "write_stdin",
        "apply_patch",
        "web_run",
        "view_image",
      ]);
      expect(loaded.registerSpies.get("./subagents/index.js")).not.toHaveBeenCalled();
      expect(loaded.registerSpies.get("./footer/index.js")).not.toHaveBeenCalled();
    } finally {
      loaded.restoreArgv();
    }
  });
});
