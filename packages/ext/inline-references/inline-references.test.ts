import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CustomEditor,
  type ExtensionAPI,
  type ExtensionContext,
  type ExtensionUIContext,
  type MessageEndEvent,
  type MessageEndEventResult,
} from "@earendil-works/pi-coding-agent";
import { getKeybindings } from "@earendil-works/pi-tui";
import { describe, expect, test, vi } from "vitest";
import registerInlineReferences, { parseInlineReferences } from "./index.js";
import { appendInlineContext } from "./context.js";

type EditorFactory = NonNullable<ReturnType<ExtensionUIContext["getEditorComponent"]>>;

describe("parseInlineReferences", () => {
  test("parses skill and prompt references", () => {
    expect(parseInlineReferences("use $skill:handoff then $prompt:review")).toEqual([
      { kind: "skill", name: "handoff", raw: "$skill:handoff" },
      { kind: "prompt", name: "review", raw: "$prompt:review" },
    ]);
  });

  test("requires token boundary and strips trailing punctuation", () => {
    expect(parseInlineReferences("cost is $5, use($skill:nope) and $skill:triage.")).toEqual([
      { kind: "skill", name: "triage", raw: "$skill:triage" },
    ]);
  });

  test("dedupes by kind and name", () => {
    expect(parseInlineReferences("$skill:triage $skill:triage $prompt:triage")).toEqual([
      { kind: "skill", name: "triage", raw: "$skill:triage" },
      { kind: "prompt", name: "triage", raw: "$prompt:triage" },
    ]);
  });
});

test.each([false, true])(
  "cleans restored text and Up-arrow history with a custom editor=%s, without stale ctx access",
  (custom) => {
    const prompt =
      "Use $skill:triage @context.txt; explain the literal <pi-bites-inline-context> tag.";
    const stored = appendInlineContext(prompt, "ATTACHED_BODY");
    const starts: ((event: unknown, ctx: ExtensionContext) => void)[] = [];
    registerInlineReferences(
      {
        on: (name: string, handler: (event: unknown, ctx: ExtensionContext) => void) => {
          if (name === "session_start") starts.push(handler);
        },
        registerMarkdownTransformer: () => {},
      } as unknown as ExtensionAPI,
      { skillsAndPrompts: false },
    );
    const original = vi.fn<EditorFactory>((...args) => new CustomEditor(...args));
    let factory: EditorFactory | undefined = custom ? original : undefined;
    const setEditorComponent = vi.fn((next: EditorFactory) => {
      factory = next;
    });
    const values = {
      hasUI: true,
      ui: { getEditorComponent: () => factory, setEditorComponent },
      sessionManager: {
        buildContextEntries: () => [
          { type: "message", message: { role: "user", content: null } },
          { type: "message", message: { role: "user" } },
          { type: "message", message: { role: "user", content: [{ type: "text", text: stored }] } },
        ],
      },
    };
    let stale = false;
    const ctx = {} as ExtensionContext;
    for (const [key, value] of Object.entries(values)) {
      Object.defineProperty(ctx, key, {
        get() {
          if (stale) throw new Error("stale extension context");
          return value;
        },
      });
    }
    const start = (event: unknown, ctx: ExtensionContext) => {
      for (const handler of starts) handler(event, ctx);
    };
    start({ reason: "startup" }, ctx);
    start({ reason: "startup" }, ctx);
    expect(setEditorComponent).toHaveBeenCalledTimes(1);
    stale = true;

    const identity = (text: string) => text;
    const args = [
      { requestRender() {}, terminal: { rows: 30 } },
      {
        borderColor: identity,
        selectList: {
          selectedPrefix: identity,
          selectedText: identity,
          description: identity,
          scrollInfo: identity,
          noMatch: identity,
        },
      },
      getKeybindings(),
    ] as unknown as Parameters<EditorFactory>;
    const editor = factory!(...args);
    if (custom) expect(original).toHaveBeenCalledWith(...args);
    editor.setText(stored);
    expect(editor.getText()).toBe(prompt);
    editor.addToHistory?.(stored);
    editor.setText("");
    editor.handleInput("\x1b[A");
    expect(editor.getText()).toBe(prompt);

    // Reload/replacement clears Pi's factory before emitting session_start again.
    factory = undefined;
    start({ reason: "reload" }, values as unknown as ExtensionContext);
    expect(setEditorComponent).toHaveBeenCalledTimes(2);
    const reloaded = factory!(...args);
    reloaded.setText(stored);
    expect(reloaded.getText()).toBe(prompt);
    reloaded.setText("");
    reloaded.handleInput("\x1b[A");
    expect(reloaded.getText()).toBe(prompt);
  },
);

// Preserve the former at-mention regression while moving its event handler here.
test("does not dereference stale extension context after file expansion starts", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "inline-references-stale-"));
  try {
    await writeFile(join(cwd, "context.txt"), "FILE_BODY_FIXTURE");
    let finalize!: (
      event: MessageEndEvent,
      ctx: ExtensionContext,
    ) => Promise<MessageEndEventResult | undefined>;
    registerInlineReferences({
      on: (name: string, handler: typeof finalize) => {
        if (name === "message_end") finalize = handler;
      },
      registerMarkdownTransformer: () => {},
    } as unknown as ExtensionAPI);
    const notify = vi.fn();
    const values = { cwd, signal: undefined, ui: { notify } };
    const ctx: Record<string, unknown> = {};
    let stale = false;
    for (const [key, value] of Object.entries(values)) {
      Object.defineProperty(ctx, key, {
        get() {
          if (stale) throw new Error("stale extension context");
          return value;
        },
      });
    }
    const handling = finalize(
      {
        type: "message_end",
        message: { role: "user", content: "Inspect @context.txt", timestamp: 0 },
      },
      ctx as unknown as ExtensionContext,
    );
    stale = true;
    await expect(handling).resolves.toMatchObject({
      message: { content: expect.stringContaining("FILE_BODY_FIXTURE") },
    });
    expect(notify).toHaveBeenCalledWith("Injected at-mention context: @context.txt", "info");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
