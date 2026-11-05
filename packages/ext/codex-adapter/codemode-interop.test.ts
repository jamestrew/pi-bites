import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createCodemodeExtension,
  DefaultResourceLoader,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { expect, test } from "vitest";
import { setup, textOf } from "./test/native-session.js";

test("the adapter and enabled builtin codemode load together without conflicts", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "codemode-interop-"));
  const extension = join(cwd, "adapter.ts");
  const adapter = fileURLToPath(new URL("./index.ts", import.meta.url));
  writeFileSync(
    extension,
    `import register from ${JSON.stringify(adapter)}; export default pi => register(pi, { current: {} });`,
  );
  try {
    const loader = new DefaultResourceLoader({
      cwd,
      agentDir: cwd,
      noExtensions: true,
      noSkills: true,
      noContextFiles: true,
      settingsManager: SettingsManager.inMemory({ codemode: { mode: "only" } }),
      additionalExtensionPaths: [extension, "builtin:codemode"],
      extensionFactories: [
        { name: "codemode", factory: createCodemodeExtension(), replaceable: true, builtin: true },
      ],
    });
    await loader.reload();
    const loaded = loader.getExtensions();
    expect(loaded.errors).toEqual([]);
    expect(loaded.warnings).toEqual([]);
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
