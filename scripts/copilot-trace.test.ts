import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { readFileSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { stream } from "@earendil-works/pi-ai/compat";
import { GITHUB_COPILOT_MODELS } from "@earendil-works/pi-ai/providers/github-copilot.models";
import { afterEach, expect, test, vi } from "vitest";
import copilotTrace, { summarizeBody, tapFetch } from "./copilot-trace.js";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, writeSync: vi.fn(actual.writeSync) };
});

const paths: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const path of paths.splice(0)) rmSync(dirname(path), { recursive: true, force: true });
});
const asFetch = (fn: (...args: Parameters<typeof fetch>) => Promise<Response>) =>
  Object.assign(fn, globalThis.fetch);
const data = Buffer.from("synthetic image").toString("base64");
const dataUrl = `data:image/png;base64,${data}`;

test("projects image placement and fingerprints without prompts, arguments, or image bytes", () => {
  const result = summarizeBody(
    JSON.stringify({
      model: "gpt-6-astra",
      instructions: "SECRET_SYSTEM",
      tools: [{ name: "private", description: "SECRET_TOOL" }],
      input: [
        { role: "user", content: [{ type: "input_text", text: "SECRET_PROMPT" }] },
        { type: "function_call", name: "codemode", arguments: "SECRET_SCRIPT" },
        {
          type: "function_call_output",
          output: [
            { type: "input_image", image_url: dataUrl, detail: "auto" },
            { type: "input_text", text: JSON.stringify({ image_url: dataUrl }) },
          ],
        },
      ],
    }),
  );
  const json = JSON.stringify(result);
  expect(json).not.toMatch(/SECRET_|synthetic image/);
  expect(json).not.toContain(data);
  expect(result.blocks).toContainEqual(
    expect.objectContaining({
      path: "input[2].output[0]",
      type: "input_image",
      detail: "auto",
      image: {
        representation: "base64",
        mime: "image/png",
        bytes: 15,
        sha256: createHash("sha256").update("synthetic image").digest("hex"),
      },
    }),
  );
  expect(result.blocks).toContainEqual(
    expect.objectContaining({ type: "input_text", containsImageDataUrl: true }),
  );
  expect(summarizeBody("not json")).toEqual({ omitted: "non-json-body" });
  expect(summarizeBody(new Uint8Array())).toEqual({ omitted: "non-string-body" });
});

test.each([
  [
    "chat",
    {
      messages: [
        {
          role: "user",
          content: [{ type: "image_url", image_url: { url: dataUrl, detail: "high" } }],
        },
      ],
    },
  ],
  [
    "anthropic",
    {
      messages: [
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              content: [
                { type: "image", source: { type: "base64", media_type: "image/png", data } },
              ],
            },
          ],
        },
      ],
    },
  ],
])("recognizes %s image blocks", (_name, body) => {
  expect(summarizeBody(JSON.stringify(body)).blocks).toContainEqual(
    expect.objectContaining({
      image: expect.objectContaining({ mime: "image/png", bytes: 15 }),
    }),
  );
});

test("transport forwards exact input/init/response and logs final headers plus HTTP rejection", async () => {
  const response = new Response("SECRET_PROVIDER_BODY", { status: 403 });
  const original = vi.fn(asFetch(async () => response));
  const records: any[] = [];
  const tap = tapFetch(original, (record) => records.push(record));
  const input = new Request("https://copilot-api.company.example/responses?token=SECRET_QUERY");
  const init = {
    method: "POST",
    signal: new AbortController().signal,
    headers: {
      Authorization: "Bearer SECRET_AUTH",
      "Copilot-Integration-Id": "vscode-chat",
      "Copilot-Vision-Request": "true",
      "X-Initiator": "agent",
      "Openai-Intent": "conversation-edits",
    },
    body: JSON.stringify({
      model: "gpt-6-astra",
      input: [{ type: "input_image", image_url: dataUrl }],
    }),
  };
  expect(await tap.fetch(input, init)).toBe(response);
  expect(original.mock.calls[0]?.[0]).toBe(input);
  expect(original.mock.calls[0]?.[1]).toBe(init);
  expect(response.bodyUsed).toBe(false);
  expect(records[0]).toMatchObject({
    event: "request",
    id: 1,
    endpoint: "https://copilot-api.company.example/responses",
    headers: { "copilot-vision-request": "true", "x-initiator": "agent" },
  });
  expect(records[1]).toMatchObject({ event: "response", id: 1, status: 403, ok: false });
  expect(JSON.stringify(records)).not.toMatch(/SECRET_|Authorization|Bearer/);
  expect(await response.text()).toBe("SECRET_PROVIDER_BODY");
});

test("ignores unrelated traffic and deactivated taps, and never changes fetch errors", async () => {
  const failure = new Error("SECRET_ERROR");
  const original = vi.fn(
    asFetch(async () => {
      throw failure;
    }),
  );
  const records: any[] = [];
  const tap = tapFetch(original, (record) => records.push(record));
  for (const url of ["https://api.githubcopilot.com/token", "https://other.example/responses"])
    await expect(tap.fetch(url)).rejects.toBe(failure);
  expect(records).toEqual([]);
  await expect(tap.fetch("https://api.githubcopilot.com/responses")).rejects.toBe(failure);
  expect(records[1]).toMatchObject({ event: "transport_error", id: 1 });
  expect(JSON.stringify(records)).not.toContain("SECRET_ERROR");
  tap.stop();
  await expect(tap.fetch("https://api.githubcopilot.com/responses")).rejects.toBe(failure);
  expect(records).toHaveLength(2);
});

test("logging failure does not fail or duplicate the request", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const response = new Response();
  const original = vi.fn(asFetch(async () => response));
  const tap = tapFetch(original, () => {
    throw new Error("SECRET_DISK_ERROR");
  });
  expect(await tap.fetch("https://api.githubcopilot.com/responses")).toBe(response);
  expect(original).toHaveBeenCalledTimes(1);
  expect(console.error).toHaveBeenCalledWith(
    "Copilot trace logging failed; requests remain unchanged.",
  );
});

test.each(["openai-responses", "openai-completions", "anthropic-messages"])(
  "sees actual stock Copilot %s SDK HTTP requests through global fetch",
  async (api) => {
    const model = Object.values(GITHUB_COPILOT_MODELS).find((model) => model.api === api);
    expect(model).toBeDefined();
    const records: any[] = [];
    const response = new Response('{"error":{"message":"SECRET_POLICY"}}', {
      status: 403,
      headers: { "content-type": "application/json" },
    });
    const transport = vi.fn(asFetch(async () => response));
    const tap = tapFetch(transport, (record) => records.push(record));
    vi.stubGlobal("fetch", tap.fetch);
    await stream(
      model!,
      {
        messages: [
          {
            role: "user",
            content: [{ type: "text", text: "SECRET_PROMPT" }],
            timestamp: 0,
          },
          {
            role: "assistant",
            api: model!.api,
            provider: model!.provider,
            model: model!.id,
            content: [
              {
                type: "toolCall",
                id: "call_test|fc_test",
                name: "view_image",
                arguments: { path: "SECRET_PATH" },
              },
            ],
            stopReason: "toolUse",
            timestamp: 0,
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
          },
          {
            role: "toolResult",
            toolCallId: "call_test|fc_test",
            toolName: "view_image",
            content: [{ type: "image", mimeType: "image/png", data }],
            isError: false,
            timestamp: 0,
          },
        ],
      },
      { apiKey: "SECRET_FAKE_KEY", maxRetries: 0 },
    ).result();
    expect(transport).toHaveBeenCalledTimes(1);
    expect(records[0]).toMatchObject({
      event: "request",
      headers: { "copilot-vision-request": "true", "x-initiator": "agent" },
    });
    expect(records[0].body.blocks).toContainEqual(
      expect.objectContaining({
        image: expect.objectContaining({ bytes: 15 }),
      }),
    );
    expect(records[1]).toMatchObject({ event: "response", status: 403 });
    expect(JSON.stringify(records)).not.toMatch(/SECRET_|synthetic image/);
  },
);

test("lifecycle uses no stale ctx, creates private logs, and restores fetch without clobbering later owners", async () => {
  const handlers: Record<string, (...args: any[]) => any> = {};
  const commands: Record<string, any> = {};
  copilotTrace({
    on(name: string, handler: (...args: any[]) => any) {
      handlers[name] = handler;
    },
    registerCommand(name: string, command: unknown) {
      commands[name] = command;
    },
    getActiveTools: () => ["codemode"],
  } as never);
  let stale = false;
  const notify = vi.fn();
  const ctx = {
    get model() {
      if (stale) throw new Error("stale ctx");
      return { id: "gpt-6-astra", provider: "github-copilot", api: "openai-responses" };
    },
    get ui() {
      if (stale) throw new Error("stale ctx");
      return { notify };
    },
  };
  const original = asFetch(async () => new Response("unchanged"));
  vi.stubGlobal("fetch", original);
  handlers.session_start!({}, ctx);
  const path = String(notify.mock.calls[0]![0]).replace("Copilot trace: ", "");
  paths.push(path);
  expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  const installed = globalThis.fetch;
  stale = true;
  await installed("https://api.githubcopilot.com/responses");
  handlers.tool_call!({ toolName: "view_image", input: { secret: "SECRET_ARGUMENT" } });
  handlers.session_shutdown!({ reason: "reload" });
  expect(globalThis.fetch).toBe(original);
  const before = readFileSync(path, "utf8");
  expect(before).toContain('"tool":"view_image"');
  expect(before).not.toContain("SECRET_ARGUMENT");
  await installed("https://api.githubcopilot.com/responses");
  expect(readFileSync(path, "utf8")).toBe(before);
  handlers.session_shutdown!({ reason: "reload" });

  stale = false;
  handlers.session_start!({}, ctx);
  const secondPath = String(notify.mock.calls.at(-1)![0]).replace("Copilot trace: ", "");
  paths.push(secondPath);
  const newerOwner = asFetch(async () => new Response());
  globalThis.fetch = newerOwner;
  await commands["copilot-trace"].handler("stop", ctx);
  expect(globalThis.fetch).toBe(newerOwner);
});

test.each(["limit", "write-failure", "initial-write-failure"])(
  "%s automatically stops the tap and updates command status",
  async (failure) => {
    const handlers: Record<string, (...args: any[]) => any> = {};
    const commands: Record<string, any> = {};
    const notify = vi.fn();
    const ctx = { ui: { notify } };
    copilotTrace({
      on(name: string, handler: (...args: any[]) => any) {
        handlers[name] = handler;
      },
      registerCommand(name: string, command: unknown) {
        commands[name] = command;
      },
      getActiveTools: () => [],
    } as never);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const original = asFetch(async () => new Response("unchanged"));
    vi.stubGlobal("fetch", original);
    const failWrite = () =>
      vi.mocked(fs.writeSync).mockImplementationOnce(() => {
        throw new Error("synthetic disk failure");
      });
    if (failure === "initial-write-failure") failWrite();
    handlers.session_start!({}, ctx);
    const path = String(notify.mock.calls[0]![0]).replace("Copilot trace: ", "");
    paths.push(path);
    const installed = globalThis.fetch;
    if (failure === "write-failure") failWrite();
    const byteLength =
      failure === "limit"
        ? vi.spyOn(Buffer, "byteLength").mockReturnValueOnce(16 * 1024 * 1024 + 1)
        : undefined;
    handlers.tool_call!({ toolName: "view_image" });
    byteLength?.mockRestore();
    await commands["copilot-trace"].handler("", ctx);
    expect(notify).toHaveBeenLastCalledWith(`Stopped: ${path}`, "info");
    expect(globalThis.fetch).toBe(original);
    const before = readFileSync(path, "utf8");
    if (failure === "limit") expect(before).toContain('"event":"trace_limit"');
    expect(await (await installed("https://api.githubcopilot.com/responses")).text()).toBe(
      "unchanged",
    );
    expect(readFileSync(path, "utf8")).toBe(before);
    handlers.session_shutdown!({ reason: "reload" });
  },
);
