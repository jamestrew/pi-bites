import type { FileEntry, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { expect, test } from "vitest";
import { setup, textOf } from "./test/native-session.js";

function extensionTool(name: string, defaultActive: boolean): ToolDefinition {
  return {
    name,
    label: name,
    description: `Return ${name}`,
    parameters: Type.Object({}),
    defaultActive,
    async execute() {
      return { content: [{ type: "text", text: name }], details: {} };
    },
  };
}

test("resume retains ordinary tool additions/removals and defaults only never-mentioned tools", async () => {
  const note = extensionTool("session_note", false);
  const original = await setup(undefined, {
    persist: true,
    excludeTools: ["view_image"],
    extensionTools: [note],
    defaultTools: ["+codemode"],
  });
  original.setTools([...original.session.getActiveToolNames(), "session_note"]);
  expect(textOf(await original.call("session_note", {}))).toBe("session_note");
  const added = original.session.sessionManager.getLeafId()!;
  const sessionFile = original.session.sessionManager.getSessionFile()!;
  await original.close();

  const resumed = await setup(undefined, {
    sessionFile,
    extensionTools: [note],
    defaultTools: ["+codemode"],
  });
  expect(resumed.session.getActiveToolNames()).toContain("session_note");
  expect(resumed.session.getCallableToolNames()).toContain("session_note");
  resumed.setTools(resumed.session.getActiveToolNames().filter((name) => name !== "session_note"));
  await resumed.run("text('removed');");
  await resumed.close();

  const reopened = await setup(undefined, {
    sessionFile,
    extensionTools: [note, extensionTool("new_tool", true), extensionTool("dormant_tool", false)],
    defaultTools: ["+codemode"],
  });
  expect(reopened.session.getActiveToolNames()).toContain("new_tool");
  expect(textOf(await reopened.call("new_tool", {}))).toBe("new_tool");
  for (const name of ["session_note", "dormant_tool", "view_image"])
    expect(reopened.session.getCallableToolNames()).not.toContain(name);
  const discovery = await reopened.run(
    "text(ALL_TOOLS.map(t=>t.name)); text(await searchTools('view_image'));",
  );
  expect(discovery.isError, textOf(discovery)).toBe(false);
  expect(textOf(discovery)).not.toContain("view_image");
  await reopened.session.navigateTree(added, { summarize: false });
  expect(reopened.session.getActiveToolNames()).toEqual(
    expect.arrayContaining(["session_note", "new_tool"]),
  );
  expect(textOf(await reopened.call("session_note", {}))).toBe("session_note");
  for (const name of ["dormant_tool", "view_image"])
    expect(reopened.session.getCallableToolNames()).not.toContain(name);
});

const timestamp = new Date(0).toISOString();
const legacyCheckpoint: FileEntry = {
  type: "custom",
  id: "legacy",
  parentId: null,
  timestamp,
  customType: "pi-bites:codex-tool-selection",
  data: {
    version: 1,
    tools: ["read", "codemode"],
    disabledVisible: [],
    projection: { kind: "active", displaced: [], visible: ["codemode"] },
  },
};
const oldTurn = (withCheckpoint: boolean): FileEntry => ({
  type: "message",
  id: "old-turn",
  parentId: withCheckpoint ? legacyCheckpoint.id : null,
  timestamp,
  message: { role: "user", content: "A turn from the old session", timestamp: 0 },
});
const normalDefaults = ["-read", "-bash", "+codemode", "+exec_command", "+write_stdin"];

test("pi-bites selects managed tools in a fresh session without native tool settings", async () => {
  const h = await setup(undefined, { useManagedDefaults: true });
  expect(h.session.getActiveToolNames()).toEqual(
    expect.arrayContaining([
      "edit",
      "write",
      "codemode",
      "exec_command",
      "write_stdin",
      "view_image",
    ]),
  );
  expect(h.session.getActiveToolNames()).not.toContain("bash");
  expect(h.session.getActiveToolNames()).not.toContain("read");
  expect(textOf(await h.run("text(ALL_TOOLS.map(t=>t.name).join(','));"))).toContain(
    "exec_command",
  );
});

test("pi-bites preserves an explicit shell-free default selection", async () => {
  const h = await setup(undefined, { defaultTools: ["read"], useManagedDefaults: true });
  expect(h.session.getActiveToolNames()).toEqual(["read"]);
});

test("pi-bites does not seed managed defaults into old histories", async () => {
  const h = await setup(undefined, { useManagedDefaults: true, entries: [oldTurn(false)] });
  expect(h.session.getActiveToolNames()).toEqual(["read", "edit", "write"]);
});

test("a manual shell command before the first model turn preserves the configured tools", async () => {
  const h = await setup(undefined, {
    defaultTools: normalDefaults,
    entries: [
      {
        type: "message",
        id: "manual-shell",
        parentId: null,
        timestamp,
        message: {
          role: "bashExecution",
          command: "printf manual",
          output: "manual",
          exitCode: 0,
          cancelled: false,
          truncated: false,
          timestamp: 0,
        },
      },
    ],
  });
  const result = await h.run("text(ALL_TOOLS.map(t=>t.name).sort().join(','));");
  expect(result.isError, textOf(result)).toBe(false);
  expect(textOf(result)).toMatch(/exec_command.*write_stdin/);
});

test.each(["conversation", "checkpoint", "both"] as const)(
  "old history without a native tool loadout never gains implicit shell tools (%s)",
  async (history) => {
    const prior = history === "checkpoint" ? legacyCheckpoint : oldTurn(history === "both");
    const h = await setup(undefined, {
      defaultTools: normalDefaults,
      entries: history === "both" ? [legacyCheckpoint, prior] : [prior],
    });
    const assertShellFree = async () => {
      const result = await h.run("text(ALL_TOOLS.map(t=>t.name));");
      expect(result.isError, textOf(result)).toBe(false);
      expect(textOf(result)).not.toMatch(/exec_command|write_stdin/);
    };
    await assertShellFree();
    h.setTools(["codemode", "read", "exec_command", "write_stdin"]);
    expect(
      textOf(await h.run("text(await tools.exec_command({cmd:'printf selected',login:false}));")),
    ).toContain("selected");
    const reselected = h.session.sessionManager.getLeafId()!;
    await h.session.navigateTree(prior.id, { summarize: false });
    await assertShellFree();
    await h.session.navigateTree(reselected, { summarize: false });
    await h.session.reload();
    expect(h.session.getCallableToolNames()).toContain("exec_command");
    expect(h.session.getCallableToolNames()).toContain("write_stdin");
  },
);
test("the resume guard keeps only explicitly added CLI tools on an unknown loadout", async () => {
  const h = await setup(undefined, {
    defaultTools: normalDefaults,
    explicitTools: ["+exec_command"],
    entries: [oldTurn(false)],
  });
  expect(h.session.getCallableToolNames()).toContain("exec_command");
  expect(h.session.getCallableToolNames()).not.toContain("write_stdin");
});

test("reload does not activate newly configured shell defaults on an unknown loadout", async () => {
  const h = await setup(undefined, {
    defaultTools: ["read", "codemode"],
    diskSettings: true,
    entries: [oldTurn(false)],
  });
  h.writeSettings(["+bash", ...normalDefaults.filter((name) => name !== "-bash")]);
  await h.session.reload();
  expect(h.session.settingsManager.getDefaultTools()).toContain("exec_command");
  expect(h.session.getActiveToolNames()).toContain("codemode");
  for (const shell of ["bash", "exec_command", "write_stdin"]) {
    expect(h.session.getCallableToolNames()).not.toContain(shell);
  }
});
