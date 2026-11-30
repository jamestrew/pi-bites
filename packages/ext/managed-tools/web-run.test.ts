import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createWebRunTool, isWebRunAvailable } from "./web-run/tool.js";

const theme = {
  bold: (s: string) => `<bold>${s}</bold>`,
  fg: (role: string, s: string) => `<${role}>${s}</${role}>`,
  bg: (_role: string, s: string) => s,
};
const marker = "citeturn0search0";
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanups.splice(0)) close();
  vi.restoreAllMocks();
});

function jwt(accountId: string) {
  return `header.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: accountId } })).toString("base64url")}.signature`;
}
async function fixture() {
  vi.stubEnv("no_proxy", "127.0.0.1");
  let reply: (res: import("node:http").ServerResponse) => void = (res) =>
    res.end(
      JSON.stringify({
        output: `result ${marker}`,
        results: [{ ref_id: "turn0search0", url: "https://example.com/article" }],
      }),
    );
  const requests: { url?: string; headers: import("node:http").IncomingHttpHeaders; body: any }[] =
    [];
  const server = createServer((req, res) => {
    let data = "";
    req
      .setEncoding("utf8")
      .on("data", (chunk) => (data += chunk))
      .on("end", () => {
        requests.push({ url: req.url, headers: req.headers, body: JSON.parse(data) });
        reply(res);
      });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => {
    server.close();
    server.closeAllConnections();
    vi.unstubAllEnvs();
  });
  const { port } = server.address() as import("node:net").AddressInfo;
  const model = {
    provider: "openai-codex",
    api: "openai-codex-responses",
    id: "fixture",
    baseUrl: `http://127.0.0.1:${port}/backend-api`,
    headers: { Authorization: "stale-model-token", "ChatGPT-Account-ID": "stale-model-account" },
  };
  const tool = createWebRunTool();
  const auth = vi.fn(async () => ({ source: "OAuth", auth: { apiKey: jwt("personal") } }));
  const ctx = {
    model,
    modelRegistry: { getProviderAuth: auth },
    getSystemPrompt: () => "private prompt",
    sessionManager: { buildContextEntries: () => ["private history"] },
  };
  const run = (
    params: Parameters<typeof tool.execute>[1] = {
      search_query: [{ q: "BBC headlines", recency: 2, domains: ["bbc.co.uk"] }],
    },
    signal?: AbortSignal,
  ) => tool.execute("call", params, signal, undefined, ctx as never);
  return {
    tool,
    ctx,
    auth,
    requests,
    run,
    setReply: (handler: typeof reply) => {
      reply = handler;
    },
  };
}

describe("web_run", () => {
  test("sends only explicit commands and scoped navigation using stock Codex OAuth", async () => {
    const h = await fixture();
    expect((await h.run()).content).toEqual([
      { type: "text", text: "result [turn0search0](<https://example.com/article>)" },
    ]);
    expect(h.auth).toHaveBeenCalledExactlyOnceWith("openai-codex");
    expect(h.requests[0]).toMatchObject({
      url: "/backend-api/codex/alpha/search",
      headers: { authorization: `Bearer ${jwt("personal")}`, "chatgpt-account-id": "personal" },
    });
    const id = h.requests[0]!.body.id;
    expect(typeof id).toBe("string");
    expect(h.requests[0]!.body).toEqual({
      id,
      model: "fixture",
      commands: { search_query: [{ q: "BBC headlines", recency: 2, domains: ["bbc.co.uk"] }] },
      settings: { allowed_callers: ["direct"], external_web_access: true },
      max_output_tokens: 8000,
    });
    await h.run({ open: [{ ref_id: "turn0search0" }], settings: { search_context_size: "low" } });
    expect(h.requests[1]!.body).toMatchObject({
      id,
      commands: { open: [{ ref_id: "turn0search0" }] },
      settings: { search_context_size: "low" },
    });
  });
  test("denies other routes and non-OAuth credentials without sending a request", async () => {
    const h = await fixture();
    for (const provider of ["openai", "github-copilot", "anthropic"]) {
      h.ctx.model.provider = provider;
      expect(isWebRunAvailable(h.ctx.model)).toBe(false);
      await expect(h.run()).rejects.toThrow(/no other provider was tried/);
    }
    expect(h.auth).not.toHaveBeenCalled();
    h.ctx.model.provider = "openai-codex";
    h.auth.mockResolvedValue({ source: "API key", auth: { apiKey: jwt("personal") } });
    await expect(h.run()).rejects.toThrow(/requires OAuth.*login openai-codex/);
    expect(h.requests).toHaveLength(0);
  });
  test("account changes rotate navigation, retain old links, and discard stale results", async () => {
    const h = await fixture();
    const first = await h.run();
    let old!: import("node:http").ServerResponse;
    h.setReply((res) => {
      old = res;
    });
    const pending = expect(h.run()).rejects.toThrow(/search context changed/);
    await expect.poll(() => h.requests.length).toBe(2);
    h.auth.mockResolvedValue({ source: "OAuth", auth: { apiKey: jwt("other") } });
    h.setReply((res) => res.end(JSON.stringify({ output: marker })));
    expect((await h.run()).content[0]).toMatchObject({ text: "[web source]" });
    expect(h.requests[2]!.body.id).not.toBe(h.requests[0]!.body.id);
    old.end(
      JSON.stringify({
        output: marker,
        results: [{ ref_id: "turn0search0", url: "https://example.com/old" }],
      }),
    );
    await pending;
    expect(first.content[0]).toMatchObject({
      text: "result [turn0search0](<https://example.com/article>)",
    });
  });
  test("aborts an in-flight request, bounds streamed output, and reports HTTP failures without retrying", async () => {
    const h = await fixture();
    h.setReply(() => {});
    const controller = new AbortController();
    const cancelled = expect(h.run(undefined, controller.signal)).rejects.toThrow(/cancelled/);
    await expect.poll(() => h.requests.length).toBe(1);
    controller.abort();
    await cancelled;
    h.setReply((res) => {
      res.write(Buffer.alloc(6 * 1024 * 1024));
      res.end("too large");
    });
    await expect(h.run()).rejects.toThrow(/exceeded 6291456 bytes/);
    h.setReply((res) => {
      res.statusCode = 503;
      res.end("temporarily unavailable");
    });
    await expect(h.run()).rejects.toThrow(
      /HTTP 503: temporarily unavailable; no other provider was tried/,
    );
    expect(h.requests).toHaveLength(3);
  });
  test.each(["http_proxy", "all_proxy"])(
    "uses %s without changing global fetch",
    async (variable) => {
      const globalFetch = globalThis.fetch;
      const h = await fixture();
      const destinations: string[] = [];
      const proxy = createServer((request, response) => {
        destinations.push(request.url ?? "");
        request.resume();
        request.on("end", () => response.end(JSON.stringify({ output: "via proxy" })));
      });
      await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
      cleanups.push(() => {
        proxy.close();
        proxy.closeAllConnections();
      });
      vi.stubEnv("http_proxy", undefined);
      vi.stubEnv("HTTP_PROXY", undefined);
      vi.stubEnv(variable, `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`);
      h.ctx.model.baseUrl = "http://fixture.invalid/backend-api";
      expect((await h.run()).content).toEqual([{ type: "text", text: "via proxy" }]);
      expect(destinations).toEqual(["http://fixture.invalid/backend-api/codex/alpha/search"]);
      expect(h.requests).toHaveLength(0);
      expect(globalThis.fetch).toBe(globalFetch);
    },
  );

  test("reports a deadline rather than retrying a stalled request", async () => {
    const h = await fixture();
    h.setReply(() => {});
    const deadline = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
    const result = expect(h.run()).rejects.toThrow(/timed out after 60 seconds/);
    await expect.poll(() => h.requests.length).toBe(1);
    deadline.abort();
    await result;
    expect(h.requests).toHaveLength(1);
  });

  test.each(["cancelled", "timed out after 60 seconds"])(
    "reports %s during credential lookup without waiting for auth or sending a request",
    async (reason) => {
      const h = await fixture();
      const auth = Promise.withResolvers<Awaited<ReturnType<typeof h.auth>>>();
      h.auth.mockReturnValue(auth.promise);
      const controller = new AbortController();
      if (reason !== "cancelled")
        vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(controller.signal);
      const pending = h.run(undefined, reason === "cancelled" ? controller.signal : undefined);
      try {
        expect(h.auth).toHaveBeenCalledOnce();
        controller.abort();
        await expect(
          Promise.race([pending, new Promise<void>((resolve) => setTimeout(resolve, 100))]),
        ).rejects.toThrow(reason);
        expect(h.requests).toHaveLength(0);
      } finally {
        auth.resolve({ source: "OAuth", auth: { apiKey: jwt("personal") } });
        await pending.catch(() => {});
      }
      expect(h.requests).toHaveLength(0);
    },
  );

  test("retires pending auth without touching stale ctx", async () => {
    const h = await fixture();
    const auth = Promise.withResolvers<Awaited<ReturnType<typeof h.auth>>>();
    h.auth.mockReturnValue(auth.promise);
    let stale = false;
    const live = () => {
      if (stale) throw new Error("stale ctx");
      return h.ctx;
    };
    const pending = h.tool.execute(
      "call",
      { search_query: [{ q: "fixture" }] },
      undefined,
      undefined,
      {
        get model() {
          return live().model;
        },
        get modelRegistry() {
          return live().modelRegistry;
        },
      } as never,
    );
    stale = true;
    h.tool.resetNavigationState();
    auth.resolve({ source: "OAuth", auth: { apiKey: jwt("personal") } });
    await expect(pending).rejects.toThrow(/search context changed/);
    expect(h.requests).toHaveLength(0);
  });
  test("keeps one styled web row as cached padding and expansion change", () => {
    const tool = createWebRunTool();
    const context = { state: {}, isPartial: false, isError: false, outputPad: 0 };
    expect(tool.renderShell).toBe("self");
    for (const [outputPad, expanded] of [
      [0, false],
      [1, false],
      [1, true],
      [0, true],
      [0, false],
    ] as const) {
      context.outputPad = outputPad;
      const call = tool.renderCall!(
        { open: [{ ref_id: "turn0search4" }] },
        theme as never,
        context as never,
      );
      const result = tool.renderResult!(
        {
          content: [{ type: "text", text: "first\nsecond" }],
          details: { route: "stock", webRun: { output_text: "", search_results: [] } },
        },
        { expanded, isPartial: false },
        theme as never,
        context as never,
      );
      expect([...call.render(200), ...result.render(200)].map((line) => line.trimEnd())).toEqual([
        "",
        (outputPad ? " " : "") + "<bold>Web</bold><accent> Open search result</accent>",
        ...(expanded
          ? ["", ...["first", "second"].map((text) => `${outputPad ? " " : ""}<dim>${text}</dim>`)]
          : []),
        "",
      ]);
    }
  });
  test.each([0, 1])("keeps standalone framing and safe widths with outputPad=%s", (outputPad) => {
    const tool = createWebRunTool();
    const plainTheme = {
      bold: (text: string) => text,
      fg: (_role: string, text: string) => text,
      bg: (_role: string, text: string) => text,
    };
    const context = { state: {}, isPartial: true, isError: false, outputPad };
    const args = {
      search_query: [{ q: "docs\u001b]52;c;INJECTED\u0007" }],
      open: [{ ref_id: "turn0view0" }],
    };
    for (const phase of ["partial", "success", "error"]) {
      for (const expanded of [false, true]) {
        context.isPartial = phase === "partial";
        context.isError = phase === "error";
        const call = tool.renderCall!(args, plainTheme as never, context as never);
        const text =
          (context.isError ? "search unavailable" : "first\n" + "界".repeat(80) + "\nlast") +
          "\u001b]52;c;INJECTED\u0007";
        const result = tool.renderResult!(
          {
            content: [{ type: "text", text }],
            details: { route: "stock", webRun: { output_text: "", search_results: [] } },
          },
          { expanded, isPartial: context.isPartial },
          plainTheme as never,
          context as never,
        );
        for (const width of [1, 2, 7, 80]) {
          const lines = [...call.render(width), ...result.render(width)];
          expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
          expect(lines[0]?.trim()).toBe("");
          expect(lines.at(-1)?.trim()).toBe("");
          expect(lines.join("\n")).not.toContain("INJECTED");
          if (width !== 80) continue;
          expect(lines[1]?.trimEnd()).toBe(
            outputPad ? " Web Search docs · Open page" : "Web Search docs · Open page",
          );
          expect(lines.filter((line) => line.includes("Web Search"))).toHaveLength(1);
          if (expanded) {
            expect(lines[2]?.trim()).toBe("");
            expect(lines.at(-2)?.trim()).toBe(context.isError ? "search unavailable" : "last");
          } else expect(lines).toHaveLength(3);
        }
      }
    }
  });
  test("includes every operation in a multi-operation call summary", () => {
    const tool = createWebRunTool();
    const call = tool.renderCall!(
      {
        search_query: [{ q: "docs" }],
        image_query: [{ q: "cats" }],
        open: [{ ref_id: "turn0view0" }],
        click: [{ ref_id: "turn0view0", id: 2 }],
        find: [{ ref_id: "turn0view0", pattern: "needle" }],
      },
      theme as never,
      { state: {}, isPartial: false, isError: false, outputPad: 0 } as never,
    );

    expect(call.render(200).join("\n")).toContain(
      "Search docs · Images cats · Open page · Click link 2 · Find needle",
    );
  });
});
