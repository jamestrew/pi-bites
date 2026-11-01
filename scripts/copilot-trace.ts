/**
 * Temporary, opt-in HTTP diagnostics. Not part of the pi-bites extension bundle.
 *   pi -e ./scripts/copilot-trace.ts
 * Logs are private pi-copilot-trace-* directories under the OS temp directory.
 * Only Copilot inference endpoints using global fetch are observed.
 * Prompts, arguments, image bytes, credentials, and response bodies are never logged.
 * Tested with Pi 1.4.0. Custom fetch implementations and WebSockets can bypass it.
 * /copilot-trace shows the log path; /copilot-trace stop disables the tap.
 */
import { createHash } from "node:crypto";
import { closeSync, mkdtempSync, openSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VERSION, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

type JsonObject = Record<string, unknown>;
type RecordTrace = (record: JsonObject) => void;
const requestHeaders = [
  "copilot-vision-request",
  "copilot-integration-id",
  "x-initiator",
  "openai-intent",
  "content-type",
];
const roles = new Set(["system", "developer", "user", "assistant", "tool"]);
const blockTypes = new Set([
  "text",
  "input_text",
  "output_text",
  "image",
  "input_image",
  "image_url",
  "function_call",
  "function_call_output",
  "tool_use",
  "tool_result",
  "thinking",
  "redacted_thinking",
  "reasoning",
  "message",
]);

function object(value: unknown): JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : {};
}

function identifier(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-zA-Z0-9_.:/|-]{1,128}$/.test(value) ? value : undefined;
}

function fingerprint(url: unknown, source: unknown): JsonObject {
  let mime: unknown;
  let encoded: unknown;
  if (typeof url === "string") {
    const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=\r\n]+)$/.exec(url);
    if (!match)
      return { representation: url.startsWith("data:") ? "unrecognized-data-url" : "remote-url" };
    [, mime, encoded] = match;
  } else {
    const value = object(source);
    mime = value.media_type;
    encoded = value.type === "base64" ? value.data : undefined;
  }
  if (typeof encoded !== "string" || !/^image\/(?:png|jpeg|gif|webp)$/.test(String(mime)))
    return { representation: "unrecognized" };
  const bytes = Buffer.from(encoded, "base64");
  return {
    representation: "base64",
    mime,
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

/** Project only known message fields, never copy arbitrary request data into logs. */
export function summarizeBody(body: unknown): JsonObject {
  if (typeof body !== "string") return { omitted: "non-string-body" };
  // A normal 32 MiB image fits; larger requests still pass through without parsing.
  if (Buffer.byteLength(body) > 64 * 1024 * 1024) return { omitted: "body-over-64MiB" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { omitted: "non-json-body" };
  }
  const root = object(parsed);
  const blocks: JsonObject[] = [];
  let truncated = false;
  function visit(value: unknown, path: string, depth: number) {
    if (blocks.length >= 2048 || depth > 16) {
      truncated = true;
      return;
    }
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        visit(value[i], `${path}[${i}]`, depth + 1);
        if (truncated) break;
      }
      return;
    }
    if (typeof value === "string") {
      blocks.push({
        path,
        textChars: value.length,
        containsImageDataUrl: value.includes("data:image/"),
      });
      return;
    }
    const node = object(value);
    const type = typeof node.type === "string" && blockTypes.has(node.type) ? node.type : undefined;
    const role = typeof node.role === "string" && roles.has(node.role) ? node.role : undefined;
    const entry: JsonObject = { path, ...(type ? { type } : {}), ...(role ? { role } : {}) };
    if (typeof node.text === "string") {
      entry.textChars = node.text.length;
      entry.containsImageDataUrl = node.text.includes("data:image/");
    }
    if (type === "function_call" || type === "tool_use" || role === "tool")
      entry.tool = identifier(node.name);
    if (node.function && object(node.function).name)
      entry.tool = identifier(object(node.function).name);
    if (type === "image" || type === "input_image" || type === "image_url") {
      const imageUrl =
        typeof node.image_url === "string" ? node.image_url : object(node.image_url).url;
      entry.image = fingerprint(imageUrl, node.source);
      const detail = node.detail ?? object(node.image_url).detail;
      if (detail === "auto" || detail === "high" || detail === "low" || detail === "original")
        entry.detail = detail;
    }
    blocks.push(entry);
    for (const key of ["content", "output", "tool_calls"])
      if (node[key] !== undefined) visit(node[key], `${path}.${key}`, depth + 1);
  }
  for (const key of ["input", "messages"]) if (root[key] !== undefined) visit(root[key], key, 0);
  return { bytes: Buffer.byteLength(body), model: identifier(root.model), blocks, truncated };
}

/** Observe Copilot inference, including enterprise hosts; never token/refresh requests. */
export function tapFetch(original: typeof fetch, record: RecordTrace) {
  let active = true;
  let sequence = 0;
  function emit(value: JsonObject) {
    if (!active) return;
    try {
      record({ time: new Date().toISOString(), ...value });
    } catch {
      active = false;
      console.error("Copilot trace logging failed; requests remain unchanged.");
    }
  }
  const wrapped = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      if (!active) return original(input, init);
      let url: URL;
      let headers: Headers;
      try {
        url = new URL(input instanceof Request ? input.url : String(input));
        headers = new Headers(
          init?.headers ?? (input instanceof Request ? input.headers : undefined),
        );
      } catch {
        return original(input, init);
      }
      if (
        (!/(^|\.)githubcopilot\.com$/.test(url.hostname) &&
          !headers.has("copilot-integration-id")) ||
        !/\/(responses|chat\/completions|messages)\/?$/.test(url.pathname)
      )
        return original(input, init);
      const id = ++sequence;
      try {
        const selected: Record<string, string> = {};
        for (const name of requestHeaders) {
          const value = headers.get(name);
          if (value !== null) selected[name] = value;
        }
        emit({
          event: "request",
          id,
          endpoint: `${url.origin}${url.pathname}`,
          headers: selected,
          body: summarizeBody(init?.body),
        });
      } catch {
        emit({ event: "request", id, omitted: "inspection-failed" });
      }
      try {
        const response = await original(input, init);
        emit({ event: "response", id, status: response.status, ok: response.ok });
        return response;
      } catch (error) {
        emit({
          event: "transport_error",
          id,
          aborted: error instanceof Error && error.name === "AbortError",
        });
        throw error;
      }
    },
    original,
  );
  return {
    fetch: wrapped,
    stop() {
      active = false;
    },
  };
}

function openTrace(onStop: () => void) {
  const directory = mkdtempSync(join(tmpdir(), "pi-copilot-trace-"));
  const path = join(directory, "trace.jsonl");
  const fd = openSync(path, "wx", 0o600);
  let closed = false;
  let bytes = 0;
  const close = () => {
    if (!closed) {
      closed = true;
      try {
        closeSync(fd);
      } catch {
        /* Diagnostics must not interfere with the session. */
      }
    }
  };
  return {
    path,
    close,
    record(value: JsonObject) {
      if (closed) return;
      try {
        const line = `${JSON.stringify(value)}\n`;
        bytes += Buffer.byteLength(line);
        // Stop at 16 MiB so an accidentally long reproduction cannot fill temp storage.
        if (bytes > 16 * 1024 * 1024) {
          writeSync(fd, '{"event":"trace_limit","limitBytes":16777216}\n');
          close();
          onStop();
          console.error("Copilot trace reached 16 MiB; logging stopped.");
          return;
        }
        writeSync(fd, line);
      } catch {
        close();
        onStop();
        console.error("Copilot trace logging failed; requests remain unchanged.");
      }
    },
  };
}

export default function copilotTrace(pi: ExtensionAPI) {
  let trace: ReturnType<typeof openTrace> | undefined;
  let stop: (() => void) | undefined;
  const shutdown = () => {
    stop?.();
    stop = undefined;
    trace?.close();
  };
  pi.on("session_start", (_event, ctx) => {
    shutdown();
    trace = openTrace(shutdown);
    const sink = trace;
    const original = globalThis.fetch;
    const tap = tapFetch(original, (value) => sink.record(value));
    globalThis.fetch = tap.fetch;
    stop = () => {
      tap.stop();
      if (globalThis.fetch === tap.fetch) globalThis.fetch = original;
    };
    sink.record({
      event: "start",
      piVersion: VERSION,
      nodeVersion: process.version,
      provider: identifier(ctx.model?.provider),
      model: identifier(ctx.model?.id),
      api: identifier(ctx.model?.api),
      activeTools: pi.getActiveTools().map(identifier),
    });
    ctx.ui.notify(`Copilot trace: ${sink.path}`, "info");
  });
  pi.on("tool_call", (event) => {
    trace?.record({ event: "tool_call", tool: identifier(event.toolName) });
  });
  pi.on("model_select", (event) => {
    trace?.record({
      event: "model",
      provider: identifier(event.model.provider),
      model: identifier(event.model.id),
      api: identifier(event.model.api),
    });
  });
  pi.on("session_shutdown", shutdown);
  pi.registerCommand("copilot-trace", {
    description: "Show the temporary Copilot HTTP trace location, or stop tracing",
    handler: async (args, ctx) => {
      if (args.trim() === "stop") shutdown();
      ctx.ui.notify(`${stop ? "Tracing" : "Stopped"}: ${trace?.path ?? "not started"}`, "info");
    },
  });
}
