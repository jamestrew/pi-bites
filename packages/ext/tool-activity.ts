import {
  keyHint,
  type ExtensionAPI,
  type ExtensionContext,
  type ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import { Box, Container, MouseRegion, type Component } from "@earendil-works/pi-tui";
import { fitLine, sanitizeSingleLine } from "./shared/terminal-text.js";
import { isActivityTool, ToolActivity, type ActivityGroup } from "./tool-activity-state.js";

const groupCommand = "tool-activity";
const groupHint = `Alt+G or /${groupCommand}`;

function line(text: string): Component {
  return { render: (width) => [fitLine(text, width)], invalidate() {} };
}

function summary({ size, pending, reads }: ActivityGroup) {
  if (pending) return `working… ${size} calls`;
  const listings = size - reads;
  const actions = [
    reads > 0 && `${reads} ${reads === 1 ? "read" : "reads"}`,
    listings > 0 && `${listings} ${listings === 1 ? "listing" : "listings"}`,
  ];
  return actions.filter(Boolean).join(", ");
}

function pathLabel(name: string, args: unknown) {
  const input = args as { path?: unknown; file_path?: unknown } | undefined;
  const path = input?.path ?? input?.file_path;
  return typeof path === "string" ? sanitizeSingleLine(path) : name === "ls" ? "." : "";
}

function isTextResult(result: unknown) {
  if (result === null || typeof result !== "object") return false;
  const content: unknown = Reflect.get(result, "content");
  return (
    Array.isArray(content) &&
    content.every(
      (part: unknown) =>
        part !== null && typeof part === "object" && Reflect.get(part, "type") === "text",
    )
  );
}

function indexResult(activity: ToolActivity, message: ToolResultMessage) {
  activity.result(
    message.toolCallId,
    message.isError || !isTextResult(message) ? "standalone" : "complete",
    true,
  );
}

function wrapRenderer(
  name: string,
  {
    renderCall,
    renderResult,
    renderShell,
  }: Required<Pick<ToolRenderers, "renderCall" | "renderResult">> &
    Pick<ToolRenderers, "renderShell">,
  findGroup: (id: string) => ActivityGroup | undefined,
  setAttachment: (id: string, redraw?: () => void) => void,
): ToolRenderers {
  type Row = { call?: Component; result?: Component };
  const rows = new WeakMap<object, Row>();
  function rowFor(state: object) {
    let row = rows.get(state);
    if (!row) {
      row = {};
      rows.set(state, row);
    }
    return row;
  }

  return {
    renderShell: "self",
    renderCall(args, theme, ctx) {
      const row = rowFor(ctx.state as object);
      try {
        row.call = renderCall(args, theme, { ...ctx, lastComponent: row.call });
      } catch (error) {
        row.call = undefined;
        setAttachment(ctx.toolCallId);
        throw error; // Let Pi render the fallback for this slot.
      }
      setAttachment(ctx.toolCallId, ctx.invalidate);
      const view = new Container();
      const path = pathLabel(name, args);
      const scanline = line(theme.bold(name) + (path ? theme.fg("accent", ` ${path}`) : ""));

      return {
        render(width) {
          view.clear();
          const group = ctx.isError ? undefined : findGroup(ctx.toolCallId);
          if (group) {
            if (group.anchor === ctx.toolCallId) {
              const hint = group.open
                ? ` (${groupHint} for groups; ${keyHint("app.tools.expand", "for output")})`
                : ` (${groupHint} for calls)`;
              const label =
                theme.bold("Tools") +
                theme.fg("accent", ` ${summary(group)}`) +
                theme.fg("dim", hint);
              const header = new Box(0, 1);
              header.addChild(
                new MouseRegion(line(label), (event) => {
                  if (event.type !== "click" || event.button !== "left") return;
                  const current = findGroup(ctx.toolCallId);
                  if (current?.anchor !== ctx.toolCallId) return;
                  current.open = !current.open;
                  return { handled: true };
                }),
              );
              view.addChild(header);
            }
            if (!group.open) return view.render(width);
            if (!ctx.expanded) {
              view.addChild(scanline);
              return view.render(width);
            }
          }

          // Pi attaches images outside its renderer slots, even for a self-rendered row.
          const frame =
            renderShell === "self"
              ? new Container()
              : new Box(ctx.outputPad, 1, (value) =>
                  theme.bg(
                    ctx.isPartial ? "toolPendingBg" : ctx.isError ? "toolErrorBg" : "toolSuccessBg",
                    value,
                  ),
                );
          if (row.call) frame.addChild(row.call);
          if (row.result) frame.addChild(row.result);
          view.addChild(frame);
          return view.render(width);
        },
        invalidate: () => view.invalidate(),
        handleMouse: (event) => view.handleMouse(event),
      };
    },
    renderResult(result, options, theme, ctx) {
      const row = rowFor(ctx.state as object);
      try {
        row.result = renderResult(result, options, theme, { ...ctx, lastComponent: row.result });
      } catch (error) {
        row.result = undefined;
        setAttachment(ctx.toolCallId);
        throw error;
      }
      // The call view owns the result only when Pi mounted that view successfully.
      return row.call ? new Container() : row.result;
    },
  };
}

export default function registerToolActivity(pi: ExtensionAPI) {
  // Only rows that actually received our wrapper may participate in a group.
  const wrappedRows = new Set<string>();
  let activity: ToolActivity | undefined;
  let lastRow: { id: string; redraw: () => void } | undefined;

  type ContextEntries = ReturnType<ExtensionContext["sessionManager"]["buildContextEntries"]>;
  let compaction: string | undefined;
  const compactionId = (entries: ContextEntries) =>
    entries[0]?.type === "compaction" ? entries[0].id : undefined;

  function rebuild(entries: ContextEntries) {
    compaction = compactionId(entries);
    // If only one use of a repeated ID survived the cut, its old attachment proves nothing.
    activity?.forgetAmbiguousRows();
    const next = new ToolActivity(wrappedRows);
    for (const entry of entries) {
      if (entry.type !== "message") continue;
      const { message } = entry;
      if (message.role === "assistant") next.assistant(message, true, true);
      if (message.role === "toolResult") indexResult(next, message);
    }
    // Native replay may have attached retained rows before the boundary hook.
    for (const id of wrappedRows) if (!next.hasCall(id)) wrappedRows.delete(id);
    if (lastRow && !wrappedRows.has(lastRow.id)) lastRow = undefined;
    activity = next;
    lastRow?.redraw();
  }

  function restore(ctx: ExtensionContext) {
    if (ctx.mode === "tui") rebuild(ctx.sessionManager.buildContextEntries());
  }

  function resetRows() {
    wrappedRows.clear();
    lastRow = undefined;
  }

  function restoreBeforeRepaint(ctx: ExtensionContext) {
    resetRows();
    restore(ctx);
  }

  pi.on("session_start", (_, ctx) => restore(ctx));
  pi.on("session_tree", (_, ctx) => restoreBeforeRepaint(ctx));
  pi.on("session_compact", (_, ctx) => restoreBeforeRepaint(ctx));
  pi.on("session_shutdown", () => {
    activity = undefined;
    resetRows();
  });
  pi.on("message_update", ({ message }) => {
    if (message.role === "assistant") activity?.assistant(message, false);
  });
  pi.on("message_end", ({ message }) => {
    if (!activity) return;
    if (message.role === "assistant") activity.assistant(message, true);
    if (message.role === "toolResult") indexResult(activity, message);
  });
  pi.on("tool_execution_update", ({ parentToolCallId, toolCallId, partialResult }) => {
    if (!parentToolCallId) {
      activity?.result(toolCallId, isTextResult(partialResult) ? "pending" : "standalone");
    }
  });
  pi.on("tool_execution_end", ({ parentToolCallId, toolCallId, result, isError }) => {
    if (!parentToolCallId) {
      activity?.result(toolCallId, isError || !isTextResult(result) ? "standalone" : "complete");
    }
  });
  pi.on("agent_end", () => activity?.settle());
  // Boundary compaction can replay without session_compact. Reconcile before new IDs arrive.
  function reconcileCompaction(_: unknown, ctx: ExtensionContext) {
    if (!activity) return;
    const entries = ctx.sessionManager.buildContextEntries();
    if (compactionId(entries) !== compaction) rebuild(entries);
  }
  pi.on("turn_start", reconcileCompaction);
  pi.on("agent_settled", reconcileCompaction);
  const toggle = {
    description: "Open or close tool activity groups",
    async handler() {
      activity?.toggleAll();
      lastRow?.redraw();
    },
  };
  pi.registerShortcut("alt+g", toggle);
  pi.registerCommand(groupCommand, toggle);
  pi.registerToolRenderer((name, next) => {
    const base = next();
    // Pi's HTML export bypasses renderers for read and ls. Other read-only tools
    // need a public way to distinguish TUI and export before they can fold here.
    if (!isActivityTool(name) || !base?.renderCall || !base.renderResult) return base;
    return wrapRenderer(
      name,
      {
        renderShell: base.renderShell,
        renderCall: base.renderCall,
        renderResult: base.renderResult,
      },
      (id) => activity?.groupFor(id),
      (id, invalidate) => {
        if (invalidate) {
          lastRow = { id, redraw: invalidate };
          if (wrappedRows.has(id)) return;
          wrappedRows.add(id);
        } else if (!wrappedRows.delete(id)) return;
        activity?.attachmentChanged(id);
      },
    );
  });
}
