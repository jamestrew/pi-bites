import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createCodemodeExtension,
  createMcpExtension,
  createToolSearchExtension,
  DefaultResourceLoader,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { expect, test } from "vitest";
import { setup, textOf } from "./test/native-session.js";

test("the installed package and Pi’s builtins load together without conflicts", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "codemode-interop-"));
  const root = fileURLToPath(new URL("../../..", import.meta.url));
  try {
    const loader = new DefaultResourceLoader({
      cwd,
      agentDir: cwd,
      noExtensions: true,
      noSkills: true,
      noContextFiles: true,
      settingsManager: SettingsManager.inMemory({
        codemode: { mode: "only" },
        defaultTools: ["+codemode"],
      }),
      additionalExtensionPaths: [root, "builtin:codemode", "builtin:tool-search", "builtin:mcp"],
      extensionFactories: [
        { name: "codemode", factory: createCodemodeExtension(), replaceable: true, builtin: true },
        {
          name: "tool-search",
          factory: createToolSearchExtension(),
          replaceable: true,
          builtin: true,
        },
        { name: "mcp", factory: createMcpExtension(), replaceable: true, builtin: true },
      ],
    });
    await loader.reload();
    const loaded = loader.getExtensions();
    expect(loaded.errors).toEqual([]);
    // A package-registered codemode would make Pi drop its builtin with a warning.
    expect(loaded.warnings).toEqual([]);
    expect(loaded.extensions.map((extension) => extension.path)).toContain("builtin:codemode");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("non-adapter models respect Pi's configured codemode on mode", async () => {
  const h = await setup(undefined, { model: "claude", codemodeMode: "on" });
  const result = await h.run("text(await tools.bash({command:'printf native'}));");
  expect(result.isError, textOf(result)).toBe(false);
  expect(textOf(result)).toContain("native");
  expect(h.declarations.at(-1)).toEqual(
    expect.arrayContaining(["read", "bash", "edit", "write", "codemode"]),
  );
});

test("disabling and re-enabling the adapter preserves native only mode and tool selection", async () => {
  const h = await setup();
  expect(
    (await h.run("text(await tools.exec_command({cmd:'printf adapter',login:false}));")).isError,
  ).toBe(false);

  h.config.current.disable = ["codexAdapter"];
  const native = await h.run("text(await tools.bash({command:'printf native'}));");
  expect(native.isError, textOf(native)).toBe(false);
  expect(textOf(native)).toContain("native");
  expect(h.declarations.at(-1)).toEqual(["codemode"]);
  expect(h.session.getCallableToolNames()).not.toContain("exec_command");
  expect(h.session.getCallableToolNames()).not.toContain("apply_patch");

  h.config.current.disable = [];
  const adapted = await h.run(
    "text(await tools.exec_command({cmd:'printf adapted',login:false}));",
  );
  expect(adapted.isError, textOf(adapted)).toBe(false);
  expect(textOf(adapted)).toContain("adapted");
});

test("model switches restore native helpers without enabling them in adapter scripts", async () => {
  const h = await setup();
  const helpers = "text({models:typeof models});";
  expect(textOf(await h.run(helpers))).toContain('"models":"undefined"');
  await h.session.setModel(h.runtime.getModel("native-test", "claude")!);
  const native = await h.run(helpers);
  expect(native.isError, textOf(native)).toBe(false);
  expect(textOf(native)).toContain('"models":"object"');
  expect(h.declarations.at(-1)).toEqual(["codemode"]);
  await h.session.setModel(h.runtime.getModel("native-test", "gpt-6.1-sol")!);
  expect(textOf(await h.run(helpers))).toContain('"models":"undefined"');
});

test("reloading with the adapter off restores native capabilities and allows re-enabling", async () => {
  const h = await setup();
  await h.run("text('adapter session');");
  h.config.current.disable = ["codexAdapter"];
  await h.session.reload();
  expect(h.session.getToolDefinition("exec_command")).toBeUndefined();
  const native = await h.run("text(await tools.bash({command:'printf native-reload'}));");
  expect(native.isError, textOf(native)).toBe(false);
  expect(textOf(native)).toContain("native-reload");
  expect(h.declarations.at(-1)).toEqual(["codemode"]);

  h.config.current.disable = [];
  await h.session.reload();
  const adapted = await h.run(
    "text(await tools.exec_command({cmd:'printf adapted-reload',login:false}));",
  );
  expect(adapted.isError, textOf(adapted)).toBe(false);
  expect(textOf(adapted)).toContain("adapted-reload");
});

test("an explicit codemode disable survives adapter reloads and model switches", async () => {
  const h = await setup(undefined, { defaultTools: ["read", "codemode"] });
  h.setTools(["read"]);
  await h.call("read", { path: "missing.txt" });
  for (const disabled of [true, false]) {
    h.config.current.disable = disabled ? ["codexAdapter"] : [];
    await h.session.reload();
    for (const model of ["claude", "gpt-6.1-sol"]) {
      await h.session.setModel(h.runtime.getModel("native-test", model)!);
      expect(h.session.getActiveToolNames(), JSON.stringify({ disabled, model })).toEqual(["read"]);
      expect(h.session.getCallableToolNames()).not.toContain("exec_command");
    }
  }
  h.setTools(["read", "codemode"]);
  const result = await h.run("text(42);");
  expect(result.isError, textOf(result)).toBe(false);
  expect(textOf(result)).toContain("42");
});

test.each(["claude", "gpt-6.1-sol"])(
  "first enabling the adapter preserves a native %s session's explicit codemode disable",
  async (model) => {
    const h = await setup(undefined, {
      model,
      config: { disable: ["codexAdapter"] },
      defaultTools: ["read", "codemode"],
    });
    h.setTools(["read"]);
    await h.call("read", { path: "missing.txt" });
    h.config.current.disable = [];
    await h.session.reload();
    await h.call("read", { path: "missing.txt" });
    expect(h.session.getActiveToolNames()).toEqual(["read"]);
  },
);

const CORE = ["read", "bash", "edit", "write"];
const PARENT_CELLS = ["gpt-6.1-sol", "claude"].flatMap((model) =>
  [false, true].flatMap((adapterOff) =>
    (["on", "only"] as const).map((mode) => ({ model, adapterOff, mode })),
  ),
);
test.each(PARENT_CELLS)(
  "$model parent (adapter off: $adapterOff, codemode $mode) nests the right tools across reload, resume and model change",
  async ({ model, adapterOff, mode }) => {
    const options = {
      codemodeMode: mode,
      defaultTools: ["+codemode"],
      config: adapterOff ? { disable: ["codexAdapter" as const] } : {},
    };
    const expectLoadout = async (
      h: Awaited<ReturnType<typeof setup>>,
      id: string,
      phase: string,
    ) => {
      const owned = id.startsWith("gpt-") && !adapterOff;
      const result = await h.run("text(ALL_TOOLS.map(t=>t.name).join(','));");
      expect(result.isError, textOf(result)).toBe(false);
      expect(textOf(result).trim().split("\n").at(-1)!.split(",").sort(), phase).toEqual(
        (owned ? ["exec_command", "write_stdin", "apply_patch", "view_image"] : [...CORE]).sort(),
      );
      expect([...h.declarations.at(-1)!].sort(), phase).toEqual(
        (owned || mode === "only" ? ["codemode"] : [...CORE, "codemode"]).sort(),
      );
    };
    const original = await setup(undefined, { ...options, model, persist: true });
    await expectLoadout(original, model, "fresh");
    await original.session.reload();
    await expectLoadout(original, model, "reloaded");
    const sessionFile = original.session.sessionManager.getSessionFile()!;
    await original.close();
    const resumed = await setup(undefined, { ...options, model, sessionFile });
    await expectLoadout(resumed, model, "resumed");
    await resumed.close();
    const other = model === "claude" ? "gpt-6.1-sol" : "claude";
    const switched = await setup(undefined, { ...options, model: other, sessionFile });
    await expectLoadout(switched, other, "resumed on another model");
  },
);
