import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ExtensionCommandContext, RegisteredCommand } from "@earendil-works/pi-coding-agent";
import { registerBitesCommands } from "./config-ui.js";

let agentDir = "";
let project = "";
vi.mock("@earendil-works/pi-coding-agent", () => ({
  getAgentDir: () => agentDir,
  CONFIG_DIR_NAME: ".pi",
  getSettingsListTheme: () => ({
    label: (value: string) => value,
    value: (value: string) => value,
    description: (value: string) => value,
    cursor: "> ",
    hint: (value: string) => value,
  }),
}));

beforeEach(() => {
  agentDir = mkdtempSync(join(tmpdir(), "pi-bites-ui-agent-"));
  project = mkdtempSync(join(tmpdir(), "pi-bites-ui-project-"));
});
afterEach(() => {
  rmSync(agentDir, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

function harness(
  queries: Array<string | undefined>,
  choices: Array<string | undefined> = [],
  inputs: Array<string | undefined> = [],
) {
  const commands = new Map<string, RegisteredCommand>();
  const events = new Map<string, () => void>();
  const screens: string[] = [];
  const initialScreens: string[] = [];
  const notify = vi.fn();
  const reload = vi.fn();
  const waitForIdle = vi.fn(async () => {});
  const confirm = vi.fn(async () => true);
  let onCustom = () => {};
  registerBitesCommands({
    on: (event: string, callback: () => void) => events.set(event, callback),
    registerCommand: (name: string, command: RegisteredCommand) => commands.set(name, command),
  } as never);
  const ctx = {
    cwd: project,
    mode: "tui",
    hasUI: true,
    modelRegistry: {
      getAvailable: () => [
        { provider: "provider", id: "allowed" },
        { provider: "provider", id: "outside-scope" },
      ],
    },
    scopedModels: [{ model: { provider: "provider", id: "allowed" } }],
    reload,
    waitForIdle,
    ui: {
      notify,
      confirm,
      select: vi.fn(async (_title: string, options: string[]) => {
        const choice = choices.shift();
        if (choice !== undefined) expect(options).toContain(choice);
        return choice;
      }),
      editor: vi.fn(async () => inputs.shift()),
      custom: vi.fn(async (factory: any) => {
        const query = queries.shift();
        let result: unknown;
        let done = false;
        const view = factory(
          undefined,
          { fg: (_: string, value: string) => value },
          undefined,
          (value: unknown) => {
            result = value;
            done = true;
          },
        );
        initialScreens.push(view.render(120).join("\n"));
        onCustom();
        if (query === undefined) view.handleInput("\x1b");
        else {
          for (const char of query) view.handleInput(char);
          screens.push(view.render(120).join("\n"));
          view.handleInput("\r");
        }
        expect(done).toBe(true);
        return result;
      }),
    },
  };
  return {
    ctx,
    commands,
    events,
    screens,
    initialScreens,
    notify,
    reload,
    waitForIdle,
    confirm,
    onCustom: (callback: () => void) => {
      onCustom = callback;
    },
    run: () => commands.get("bites")!.handler("", ctx as unknown as ExtensionCommandContext),
  };
}

function globalConfig() {
  return JSON.parse(readFileSync(join(agentDir, "pi-bites.json"), "utf8"));
}

test("replaces legacy commands and edits models through searchable, scoped choices without stale ctx access", async () => {
  const h = harness([
    "subagents.defaultModel",
    "provider/allowed",
    "autoMode.model",
    "provider/outside-scope",
    undefined,
  ]);
  expect([...h.commands.keys()]).toEqual(["bites"]);
  h.onCustom(() => {
    for (const key of Object.keys(h.ctx))
      Object.defineProperty(h.ctx, key, {
        configurable: true,
        get() {
          throw new Error(`stale ctx: ${key}`);
        },
      });
  });
  await h.run();
  expect(globalConfig()).toEqual({
    subagents: { defaultModel: "provider/allowed" },
    autoMode: { model: "provider/outside-scope" },
  });
  // The out-of-scope query is only selectable for non-subagent model settings.
  expect(h.screens[1]).toContain("provider/allowed");
  expect(h.initialScreens[1]).not.toContain("provider/outside-scope");
  expect(h.screens[3]).toContain("provider/outside-scope");
  expect(h.reload).toHaveBeenCalledExactlyOnceWith();
  expect(h.notify).not.toHaveBeenCalled();
});

test("supports project overrides, enums, booleans, numeric fields, JSON arrays, and empty commands", async () => {
  const h = harness(
    [
      "Save to",
      "subagents.maxConcurrent",
      "autoMode.thinking",
      "subagents.fleetView",
      "notifications.command",
      "bashGate.rules",
      "extensions.spotme",
      undefined,
    ],
    [
      "project",
      "Edit value",
      "high",
      "false",
      "Edit value",
      "Edit value",
      "Disabled in this scope",
    ],
    ["5", "", '[{"cmd":"bun","subcommands":"test"}]'],
  );
  await h.run();
  expect(JSON.parse(readFileSync(join(project, ".pi", "pi-bites.json"), "utf8"))).toEqual({
    subagents: { maxConcurrent: 5, fleetView: false },
    autoMode: { thinking: "high" },
    notifications: { command: "" },
    bashGate: { rules: [{ cmd: "bun", subcommands: "test" }] },
    disable: ["spotme"],
  });
  expect(h.reload).toHaveBeenCalledOnce();
  expect(h.notify).not.toHaveBeenCalled();
});

test("reset removes an override and cancelling dialogs writes nothing", async () => {
  writeFileSync(
    join(agentDir, "pi-bites.json"),
    '{"subagents":{"defaultModel":"provider/current"},"custom":true}',
  );
  const h = harness(
    ["subagents.defaultModel", "Reset to inherited", "notifications.command", undefined],
    [undefined],
  );
  await h.run();
  expect(globalConfig()).toEqual({ custom: true });
  expect(h.reload).toHaveBeenCalledOnce();
  const cancelled = harness(
    ["autoMode.thinking", "smallModel.model", undefined, undefined],
    [undefined],
  );
  await cancelled.run();
  expect(cancelled.reload).not.toHaveBeenCalled();
});

test("invalid input is reported without writing; later edits can still succeed", async () => {
  const h = harness(
    ["subagents.maxConcurrent", "subagents.maxConcurrent", "subagents.maxConcurrent", undefined],
    ["Edit value", "Edit value", "Edit value"],
    ["not JSON", "0", "4"],
  );
  await h.run();
  expect(globalConfig()).toEqual({ subagents: { maxConcurrent: 4 } });
  expect(h.notify).toHaveBeenCalledTimes(2);
  expect(h.reload).toHaveBeenCalledOnce();
});

test("malformed files fail closed before opening the UI", async () => {
  const bytes = "{ user settings";
  writeFileSync(join(agentDir, "pi-bites.json"), bytes);
  const h = harness([]);
  await h.run();
  expect(readFileSync(join(agentDir, "pi-bites.json"), "utf8")).toBe(bytes);
  expect(h.ctx.ui.custom).not.toHaveBeenCalled();
  expect(h.notify).toHaveBeenCalledWith(
    expect.stringContaining("Failed to update config"),
    "error",
  );
  expect(h.reload).not.toHaveBeenCalled();
});

test("session replacement during a dialog cancels writes and reload", async () => {
  const h = harness(["smallModel.model"]);
  h.onCustom(() => h.events.get("session_start")!());
  await h.run();
  expect(h.ctx.ui.custom).toHaveBeenCalledOnce();
  expect(h.reload).not.toHaveBeenCalled();
  expect(h.notify).not.toHaveBeenCalled();
});

test("reports reload failure after saving settings", async () => {
  const h = harness(["subagents.fleetView", undefined], ["false"]);
  h.reload.mockRejectedValueOnce(new Error("reload broke") as never);
  await h.run();
  expect(globalConfig()).toEqual({ subagents: { fleetView: false } });
  expect(h.notify).toHaveBeenCalledWith(
    expect.stringContaining("Settings saved, but could not apply them"),
    "error",
  );
});

test.each(["rpc", "print", "json"])(
  "%s mode never opens the UI, even with hasUI=true",
  async (mode) => {
    const h = harness([]);
    h.ctx.mode = mode;
    await h.run();
    expect(h.ctx.ui.custom).not.toHaveBeenCalled();
    expect(h.notify).toHaveBeenCalledWith("/bites requires TUI mode.", "error");
  },
);

test("project editors start with inherited values and reset exposes global settings", async () => {
  writeFileSync(join(agentDir, "pi-bites.json"), '{"statusline":{"command":"echo global"}}');
  const h = harness(
    ["Save to", "statusline.command", "statusline.command", undefined],
    ["project", "Edit value", "Reset to inherited / built-in value"],
    ["echo project"],
  );
  await h.run();
  expect(h.ctx.ui.editor).toHaveBeenCalledWith("statusline.command", "echo global");
  expect(JSON.parse(readFileSync(join(project, ".pi", "pi-bites.json"), "utf8"))).toEqual({});
  expect(globalConfig()).toEqual({ statusline: { command: "echo global" } });
  expect(h.reload).toHaveBeenCalledOnce();
});

test("waits for a busy session to become idle before applying settings", async () => {
  const h = harness(["subagents.fleetView", undefined], ["false"]);
  const idle = Promise.withResolvers<void>();
  h.waitForIdle.mockReturnValueOnce(idle.promise);
  const run = h.run();
  await vi.waitFor(() => expect(h.waitForIdle).toHaveBeenCalledOnce());
  expect(h.confirm).toHaveBeenCalledOnce();
  expect(h.reload).not.toHaveBeenCalled();
  idle.resolve();
  await run;
  expect(h.reload).toHaveBeenCalledOnce();
});

test("session replacement while waiting for idle cancels the pending reload", async () => {
  const h = harness(["subagents.fleetView", undefined], ["false"]);
  const idle = Promise.withResolvers<void>();
  h.waitForIdle.mockReturnValueOnce(idle.promise);
  const run = h.run();
  await vi.waitFor(() => expect(h.waitForIdle).toHaveBeenCalledOnce());
  h.events.get("session_start")!();
  idle.resolve();
  await run;
  expect(h.reload).not.toHaveBeenCalled();
});

test("deferring apply preserves running descendants and leaves settings saved", async () => {
  const h = harness(["subagents.fleetView", undefined], ["false"]);
  const descendant = new AbortController();
  // A full reload emits shutdown and aborts active descendants.
  h.reload.mockImplementation(() => descendant.abort());
  h.confirm.mockResolvedValueOnce(false);
  await h.run();
  expect(h.confirm).toHaveBeenCalledWith(
    "Apply saved pi-bites settings?",
    expect.stringContaining("running or queued subagents"),
  );
  expect(globalConfig()).toEqual({ subagents: { fleetView: false } });
  expect(descendant.signal.aborted).toBe(false);
  expect(h.reload).not.toHaveBeenCalled();
  expect(h.waitForIdle).not.toHaveBeenCalled();
  expect(h.notify).toHaveBeenCalledWith(
    "Settings saved. Run /reload when ready to apply them.",
    "info",
  );
});

test("reports apply failure even if reload emitted shutdown before failing", async () => {
  const h = harness(["subagents.fleetView", undefined], ["false"]);
  h.reload.mockImplementation(() => {
    h.events.get("session_shutdown")!();
    throw new Error("reload broke after shutdown");
  });
  await h.run();
  expect(h.notify).toHaveBeenCalledWith(expect.stringContaining("could not apply them"), "error");
});
