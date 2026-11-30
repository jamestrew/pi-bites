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

test("legacy adapter checkpoints do not infer shell permissions", async () => {
  const h = await setup(undefined, {
    defaultTools: ["read", "codemode"],
    entries: [
      {
        type: "custom",
        id: "legacy",
        parentId: null,
        timestamp: new Date(0).toISOString(),
        customType: "pi-bites:codex-tool-selection",
        data: {
          selection: [
            "read",
            "bash",
            "edit",
            "write",
            "exec_command",
            "write_stdin",
            "apply_patch",
          ],
          displaced: ["read", "bash"],
        },
      } as FileEntry,
    ],
  });
  const result = await h.run(`text(ALL_TOOLS.map(t=>t.name));`);
  expect(result.isError, textOf(result)).toBe(false);
  expect(h.session.getActiveToolNames().sort()).toEqual(["codemode", "read"]);
  expect(textOf(result)).not.toContain("exec_command");
  await h.session.setModel(h.runtime.getModel("native-test", "claude")!);
  expect(h.session.getActiveToolNames().sort()).toEqual(["codemode", "read"]);
});
