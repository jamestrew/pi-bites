import type { BitesConfig } from "./config.js";
import type { ToolRenderers } from "@earendil-works/pi-coding-agent";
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
  "./managed-tools/index.js",
] as const;

type RegisterModule = (typeof registerModules)[number];

async function loadExtension(
  options: {
    disable?: BitesConfig["disable"];
    argv?: string[];
    subagent?: string;
    realManagedTools?: boolean;
    realCustomTools?: boolean;
    toolActivity?: boolean;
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
  const real = new Set<RegisterModule>();
  if (options.realManagedTools) real.add("./managed-tools/index.js");
  if (options.realCustomTools) real.add("./tools.js");
  for (const modulePath of registerModules) {
    if (real.has(modulePath)) {
      vi.doUnmock(modulePath);
      continue;
    }
    const spy = vi.fn();
    if (modulePath === "./bash-gate/index.js") spy.mockReturnValue(bashGate);
    if (modulePath === "./ponytail/index.js") spy.mockReturnValue(previewPonytailPrompt);
    if (modulePath === "./managed-tools/index.js")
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
    (_cwd: string, _warn?: (message: string) => void): BitesConfig => ({
      ...(options.disable && { disable: options.disable }),
      ...(options.toolActivity !== undefined && {
        toolActivity: { enabled: options.toolActivity },
      }),
    }),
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
    registerToolRenderer: vi.fn(),
    registerShortcut: vi.fn(),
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
      );
      expect(loaded.registerSpies.get("./ponytail/index.js")).toHaveBeenCalledTimes(1);
      expect(loaded.registerSpies.get("./managed-tools/index.js")).toHaveBeenCalledWith(
        loaded.pi,
        loaded.bashGate,
        undefined,
      );
      expect(loaded.registerSpies.get("./context.js")).toHaveBeenCalledWith(
        loaded.pi,
        expect.any(Function),
      );
      const preview = loaded.registerSpies.get("./context.js")?.mock.calls[0]?.[1];
      expect(
        preview("base", {
          model: { provider: "openai-codex" },
          getSystemPromptOptions: () => ({ cwd: "/tmp" }),
        }),
      ).toBe("ponytail:base");
      expect(loaded.registerBitesCommands).toHaveBeenCalledTimes(1);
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
          { files, skillsAndPrompts },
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

  test("managed tools do not replace Pi core tools or codemode", async () => {
    const loaded = await loadExtension({ realManagedTools: true });
    const ctx = {
      cwd: process.cwd(),
      model: {
        id: "gpt-6",
        provider: "openai-codex",
        api: "openai-codex-responses",
        input: ["text", "image"],
      },
      ui: { notify: vi.fn() },
      sessionManager: {
        getSessionId: () => "assembled-session",
        getBranch: () => [],
        getEntries: () => [],
      },
      modelRegistry: {},
      isProjectTrusted: () => true,
    };
    try {
      for (const handler of loaded.handlers.get("session_start") ?? []) await handler({}, ctx);
      const registeredTool = (name: string) =>
        loaded.pi.registerTool.mock.calls.find(([tool]) => tool.name === name)?.[0] as
          | { exposure?: string }
          | undefined;
      expect(registeredTool("codemode")).toBeUndefined();
      expect(registeredTool("exec_command")?.exposure).toBe("direct");
      expect(registeredTool("apply_patch")).toBeUndefined();
      const active = loaded.getActiveTools();
      for (const handler of loaded.handlers.get("model_select") ?? [])
        await handler({}, { ...ctx, model: { ...ctx.model, provider: "work-provider" } });
      expect(loaded.getActiveTools()).toEqual(active);
    } finally {
      for (const handler of loaded.handlers.get("session_shutdown") ?? [])
        await handler({ reason: "quit" }, ctx);
      loaded.restoreArgv();
    }
  });

  test("assembled subagent loads managed tools without parent-only features", async () => {
    const loaded = await loadExtension({ subagent: "general", realManagedTools: true });
    try {
      expect(loaded.pi.registerTool.mock.calls.map(([tool]) => tool.name)).toEqual([
        "exec_command",
        "write_stdin",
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

test.each([true, false])("production read expansion with tool activity %s", async (enabled) => {
  const { pi, restoreArgv } = await loadExtension({
    realCustomTools: true,
    toolActivity: enabled,
  });
  try {
    const { initTheme, ToolExecutionComponent } = await import("@earendil-works/pi-coding-agent");
    initTheme("dark");
    const call = pi.registerTool.mock.calls
      .map(([tool]) => tool)
      .find((tool) => tool.name === "read") as ToolRenderers;
    const resolve = pi.registerToolRenderer.mock.calls[0]?.[0];
    const row = new ToolExecutionComponent(
      "read",
      "fixture",
      { path: "fixture.txt" },
      { showImages: false },
      resolve ? resolve("read", () => call) : call,
      { requestRender() {} } as never,
      process.cwd(),
    );
    row.updateResult({
      content: [{ type: "text", text: "A distinctive read result" }],
      isError: false,
    });
    expect(row.render(80).join("\n")).not.toContain("A distinctive read result");
    row.setExpanded(true);
    expect(row.render(80).join("\n").includes("A distinctive read result")).toBe(enabled);
  } finally {
    restoreArgv();
  }
});
