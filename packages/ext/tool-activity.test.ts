import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
  createReadToolDefinition,
  initTheme,
  ToolExecutionComponent,
  type ExtensionAPI,
  type ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import { expect, test } from "vitest";
import registerToolActivity from "./tool-activity.js";

function setup() {
  initTheme("dark");
  type Handler = (event: unknown, ctx: unknown) => void;
  const handlers = new Map<string, Handler>();
  const commands = new Map<string, () => Promise<void>>();
  let resolver!: Parameters<ExtensionAPI["registerToolRenderer"]>[0];
  let toggle!: () => Promise<void>;
  const cwd = process.cwd();
  registerToolActivity({
    on(name: string, handler: Handler) {
      handlers.set(name, handler);
    },
    registerToolRenderer(next: typeof resolver) {
      resolver = next;
    },
    registerCommand(name: string, options: { handler: () => Promise<void> }) {
      commands.set(name, options.handler);
    },
    registerShortcut(_key: string, options: { handler: () => Promise<void> }) {
      toggle = options.handler;
    },
  } as unknown as ExtensionAPI);
  const read = createReadToolDefinition(cwd) as ToolRenderers;
  const notices = { requestRender() {} };
  return {
    read,
    dispatch(type: string, event: object, entries: unknown[] = []) {
      let current = true;
      handlers.get(type)?.(event, {
        get mode() {
          if (!current) throw new Error("Stale extension context");
          return "tui";
        },
        get sessionManager() {
          if (!current) throw new Error("Stale extension context");
          return { buildContextEntries: () => entries };
        },
      });
      current = false;
    },
    row(id: string, { name = "read", base = read, path = `${id}.txt` } = {}) {
      return new ToolExecutionComponent(
        name,
        id,
        { path },
        { showImages: false },
        resolver(name, () => base),
        notices as never,
        cwd,
      );
    },
    toggle: () => toggle(),
    command: (name: string) => commands.get(name)!(),
  };
}

function batch(...ids: string[]): AssistantMessage {
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
  return {
    role: "assistant",
    content: ids.map((id) => ({
      type: "toolCall",
      name: "read",
      id,
      arguments: { path: `${id}.txt` },
    })),
    api: "openai-completions",
    provider: "test",
    model: "test",
    stopReason: "toolUse",
    timestamp: 10,
    usage: { ...usage, cost: { ...usage, total: 0 } },
  };
}

function result(id: string, isError = false) {
  return {
    role: "toolResult" as const,
    toolCallId: id,
    toolName: "read",
    content: [{ type: "text" as const, text: isError ? "Permission denied" : `Content of ${id}` }],
    isError,
    timestamp: 20,
  };
}

function render(rows: ToolExecutionComponent[], width = 80) {
  return rows.flatMap((row) =>
    row
      .render(width)
      .map((line) => stripVTControlCharacters(line).trim())
      .filter(Boolean),
  );
}

test("a failed call splits the fold in live and restored transcripts", () => {
  const message = batch("first", "denied", "second", "third");
  const ids = ["first", "denied", "second", "third"] as const;
  const live = setup();
  live.dispatch("session_start", {});
  live.dispatch("message_end", { message });
  const liveRows = ids.map((id) => live.row(id));

  const results = ids.map((id) => result(id, id === "denied"));
  for (const [i, toolResult] of Array.from(results.entries()).reverse()) {
    live.dispatch("tool_execution_end", {
      toolCallId: toolResult.toolCallId,
      toolName: "read",
      result: toolResult,
      isError: toolResult.isError,
    });
    liveRows[i]!.updateResult(toolResult);
  }

  const resume = setup();
  const resumedRows = ids.map((id) => resume.row(id));
  results.forEach((toolResult, i) => resumedRows[i]!.updateResult(toolResult));
  resume.dispatch(
    "session_start",
    {},
    [message, ...results].map((item) => ({
      type: "message",
      message: item,
    })),
  );

  const expected = [
    "read first.txt",
    "read denied.txt",
    "Permission denied",
    "Tools 2 reads (Alt+G or /tool-activity for calls)",
  ];
  expect(render(liveRows)).toEqual(expected);
  expect(render(resumedRows)).toEqual(expected);
});

test.each(["alt+e", "alt+g"] as const)(
  "opening groups leaves native %s output expansion independent",
  async (expandKey) => {
    const requirePi = createRequire(import.meta.resolve("@earendil-works/pi-coding-agent"));
    const {
      getKeybindings,
      KeybindingsManager,
      setKeybindings,
      visibleWidth,
    }: typeof import("@earendil-works/pi-tui") = await import(
      pathToFileURL(requirePi.resolve("@earendil-works/pi-tui")).href
    );
    const previous = getKeybindings();
    setKeybindings(
      new KeybindingsManager(
        { "app.tools.expand": { defaultKeys: "ctrl+o" } },
        {
          "app.tools.expand": expandKey,
        },
      ),
    );
    try {
      const { dispatch, row, toggle, command } = setup();
      // Pi reserves the conflicting key for native expansion; use the command instead.
      const toggleGroup = expandKey === "alt+g" ? () => command("tool-activity") : toggle;
      dispatch("session_start", {});
      dispatch("message_update", { message: batch("one") });
      const first = row("one");
      expect(render([first])).toEqual(["read one.txt"]);

      const message = batch("one", "two");
      dispatch("message_update", { message });
      const second = row("two");
      const rows = [first, second];
      expect(render(rows)).toEqual(["Tools working… 2 calls (Alt+G or /tool-activity for calls)"]);
      dispatch("message_end", { message });
      for (const tool of rows) tool.setArgsComplete();
      for (const [id, tool] of [
        ["one", first],
        ["two", second],
      ] as const) {
        const toolResult = result(id);
        dispatch("tool_execution_end", { toolCallId: id, result: toolResult, isError: false });
        tool.updateResult(toolResult);
        dispatch("message_end", { message: toolResult });
      }

      first.setExpanded(true);
      expect(render(rows)).toEqual(["Tools 2 reads (Alt+G or /tool-activity for calls)"]);
      await toggleGroup();
      expect(render(rows)).toEqual([
        `Tools 2 reads (Alt+G or /tool-activity for groups; ${expandKey} for output)`,
        "read one.txt",
        "Content of one",
        "read two.txt",
      ]);
      expect(render(rows, 7).every((line) => visibleWidth(line) <= 7)).toBe(true);

      await toggleGroup();
      expect(render(rows)).toEqual(["Tools 2 reads (Alt+G or /tool-activity for calls)"]);
    } finally {
      setKeybindings(previous);
    }
  },
);

test("incomplete calls stop reporting activity when a run settles", () => {
  const { dispatch, row } = setup();
  dispatch("session_start", {});
  dispatch("message_update", { message: batch("one", "two") });
  const rows = [row("one"), row("two")];
  expect(render(rows)[0]).toContain("working…");
  dispatch("agent_end", {});
  expect(render(rows)).toEqual(["read one.txt", "read two.txt"]);
});

test("a partial image breaks the group before the tool completes", () => {
  const { dispatch, row } = setup();
  dispatch("session_start", {});
  dispatch("message_end", { message: batch("image", "one", "two") });
  const rows = [row("image"), row("one"), row("two")];
  expect(render(rows)[0]).toContain("3 calls");
  const partial = {
    ...result("image"),
    content: [{ type: "image" as const, mimeType: "image/png", data: "" }],
  };
  dispatch("tool_execution_update", { toolCallId: "image", partialResult: partial });
  rows[0]!.updateResult(partial, true);
  expect(render(rows)[0]).toBe("read image.txt");
  expect(render(rows).at(-1)).toContain("2 calls");
});

test("a competing renderer cannot make another call disappear", () => {
  const message = batch("directory", "file");
  message.content[0] = {
    type: "toolCall",
    name: "ls",
    id: "directory",
    arguments: { path: "directory.txt" },
  };
  const listing = { ...result("directory"), toolName: "ls" };
  const file = result("file");
  const partialRenderer: ToolRenderers = {
    renderCall() {
      return { render: () => ["custom ls"], invalidate() {} };
    },
  };
  for (const restored of [false, true]) {
    const { dispatch, row } = setup();
    if (!restored) {
      dispatch("session_start", {});
      dispatch("message_end", { message });
    }
    const directory = row("directory", { name: "ls", base: partialRenderer });
    const read = row("file");
    directory.updateResult(listing);
    read.updateResult(file);
    if (restored) {
      dispatch(
        "session_start",
        {},
        [message, listing, file].map((item) => ({
          type: "message",
          message: item,
        })),
      );
    } else {
      for (const item of [file, listing]) dispatch("message_end", { message: item });
    }
    expect(render([directory, read])).toContain("custom ls");
    expect(render([directory, read])).toContain("read file.txt");
  }
});

test("a reused call ID cannot orphan a collapsed row", () => {
  const firstBatch = batch("first", "second");
  const laterCall: AssistantMessage = {
    ...batch("first"),
    content: [{ type: "toolCall", id: "first", name: "read", arguments: { path: "later.txt" } }],
  };
  const first = result("first");
  const second = result("second");
  for (const restored of [false, true]) {
    const { dispatch, row } = setup();
    if (!restored) {
      dispatch("session_start", {});
      dispatch("message_end", { message: firstBatch });
    }
    const earlier = [row("first"), row("second")];
    earlier[0]!.updateResult(first);
    earlier[1]!.updateResult(second);
    if (!restored) {
      dispatch("message_end", { message: first });
      dispatch("message_end", { message: second });
      expect(render(earlier)).toEqual(["Tools 2 reads (Alt+G or /tool-activity for calls)"]);
      dispatch("message_end", { message: laterCall });
    }
    const later = row("first", { path: "later.txt" });
    later.updateResult(first);
    if (restored) {
      dispatch(
        "session_start",
        {},
        [firstBatch, first, second, laterCall, first].map((message) => ({
          type: "message",
          message,
        })),
      );
    } else {
      dispatch("message_end", { message: first });
    }
    expect(render([...earlier, later])).toEqual([
      "read first.txt",
      "read second.txt",
      "read later.txt",
    ]);
  }
});

test.each([
  ["reuse after compaction at turn_start", "turn_start"],
  ["reuse after compaction at agent_settled", "agent_settled"],
  ["reuse before compaction", undefined],
] as const)(
  "boundary compaction keeps replayed folds but drops old row attachments: %s",
  (_scenario, boundaryBeforeReuse) => {
    const { dispatch, row } = setup();
    dispatch("session_start", {});
    dispatch("message_end", { message: batch("reused") });
    row("reused").updateResult(result("reused"));

    const kept = batch("kept", "also-kept");
    const keptResults = [result("kept"), result("also-kept")];
    for (const message of [kept, ...keptResults]) dispatch("message_end", { message });

    // Native replay has already attached retained rows by either boundary.
    const retained = [row("kept"), row("also-kept")];
    retained.forEach((tool, index) => tool.updateResult(keptResults[index]!));
    const keptEntries = [
      { type: "compaction", id: "cut" },
      ...[kept, ...keptResults].map((message) => ({ type: "message", message })),
    ];
    if (boundaryBeforeReuse) dispatch(boundaryBeforeReuse, {}, keptEntries);
    expect(render(retained)).toEqual(["Tools 2 reads (Alt+G or /tool-activity for calls)"]);

    const next = batch("reused", "file");
    next.content[0] = { type: "toolCall", id: "reused", name: "ls", arguments: {} };
    dispatch("message_end", { message: next });
    const listing = row("reused", {
      name: "ls",
      base: { renderCall: () => ({ render: () => ["custom ls"], invalidate() {} }) },
    });
    const file = row("file");
    const listed = { ...result("reused"), toolName: "ls" };
    const read = result("file");
    listing.updateResult(listed);
    file.updateResult(read);
    for (const message of [listed, read]) dispatch("message_end", { message });
    dispatch("agent_settled", {}, [
      ...keptEntries,
      ...[next, listed, read].map((message) => ({ type: "message", message })),
    ]);
    expect(render([listing, file])).toEqual(["custom ls", "Content of reused", "read file.txt"]);
  },
);

test("a throwing call renderer leaves Pi's argument fallback, validation error, and next call visible", () => {
  const { dispatch, row, read } = setup();
  const base: ToolRenderers = {
    ...read,
    renderCall(args) {
      const path = (args as { path: unknown }).path;
      if (typeof path !== "string") throw new TypeError("Expected a path");
      return { render: () => [path], invalidate() {} };
    },
  };
  dispatch("session_start", {});
  dispatch("message_end", { message: batch("invalid", "next") });
  const anchor = row("invalid", { base });
  const next = row("next");
  expect(render([anchor, next])[0]).toContain("2 calls");

  anchor.updateArgs({ path: 123 });
  const error = {
    ...result("invalid", true),
    content: [{ type: "text" as const, text: "Validation failed: expected path to be a string" }],
  };
  anchor.updateResult(error);
  expect(render([anchor, next])).toEqual([
    "read path=123",
    "Validation failed: expected path to be a string",
    "read next.txt",
  ]);
});

test("a throwing result renderer shows Pi's result fallback instead of stale partial output", () => {
  const { dispatch, row, read } = setup();
  const base: ToolRenderers = {
    ...read,
    renderResult(_result, { isPartial }) {
      if (!isPartial) throw new Error("Cannot render final result");
      return { render: () => ["partial output"], invalidate() {} };
    },
  };
  dispatch("session_start", {});
  dispatch("message_end", { message: batch("broken", "next") });
  const anchor = row("broken", { base });
  const next = row("next");
  anchor.updateResult(result("broken"), true);
  anchor.updateResult(result("broken"));
  expect(render([anchor, next])).toEqual(["read broken.txt", "Content of broken", "read next.txt"]);
});
