import { createHash, randomUUID } from "node:crypto";
import { Box, Container, Spacer, Text } from "@earendil-works/pi-tui";
import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import type { OwnedToolDefinition, ToolExecutionContext } from "../tool-execution.js";
import { Type } from "typebox";

import { codexAccountId } from "../../codex-account.js";
import { fetchSearch, type SearchOutput } from "./http.js";
import { summarizeWebRunCall } from "./summary.js";
import { fitLine, sanitizeText } from "../../shared/terminal-text.js";
import { waitForOperation } from "../../shared/abortable-wait.js";

const RESPONSES_APIS = new Set(["openai-responses", "openai-codex-responses"]);
const STOCK_CODEX_PROVIDER = "openai-codex";
const MAX_NAVIGATION_CALLS = 32;

const query = Type.Object(
  {
    q: Type.String({ maxLength: 4096 }),
    recency: Type.Optional(Type.Integer({ minimum: 0, description: "Recent days" })),
    domains: Type.Optional(Type.Array(Type.String({ maxLength: 253 }), { maxItems: 20 })),
  },
  { additionalProperties: false },
);

const parameters = Type.Object(
  {
    search_query: Type.Optional(Type.Array(query, { minItems: 1, maxItems: 4 })),
    image_query: Type.Optional(Type.Array(query, { minItems: 1, maxItems: 4 })),
    open: Type.Optional(
      Type.Array(
        Type.Object(
          {
            ref_id: Type.String({ maxLength: 8192 }),
            lineno: Type.Optional(Type.Integer({ minimum: 0 })),
          },
          { additionalProperties: false },
        ),
        { minItems: 1, maxItems: 10, description: "Reference IDs or URLs to open" },
      ),
    ),
    click: Type.Optional(
      Type.Array(
        Type.Object(
          { ref_id: Type.String({ maxLength: 8192 }), id: Type.Integer({ minimum: 0 }) },
          { additionalProperties: false },
        ),
        { minItems: 1, maxItems: 10 },
      ),
    ),
    find: Type.Optional(
      Type.Array(
        Type.Object(
          { ref_id: Type.String({ maxLength: 8192 }), pattern: Type.String({ maxLength: 4096 }) },
          { additionalProperties: false },
        ),
        { minItems: 1, maxItems: 10 },
      ),
    ),
    response_length: Type.Optional(
      Type.Union([Type.Literal("short"), Type.Literal("medium"), Type.Literal("long")]),
    ),
    settings: Type.Optional(
      Type.Object(
        {
          search_context_size: Type.Optional(
            Type.Union([Type.Literal("low"), Type.Literal("medium"), Type.Literal("high")]),
          ),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

type Model = NonNullable<ToolExecutionContext["model"]>;
type ProviderAuth = NonNullable<
  Awaited<ReturnType<ToolExecutionContext["modelRegistry"]["getProviderAuth"]>>
>["auth"];

interface WebRunRenderState {
  call?: Box;
}

export interface WebRunDetails {
  route: "stock";
  webRun: SearchOutput;
}

export function isWebRunAvailable(model: Pick<Model, "provider" | "api"> | undefined): boolean {
  return (
    model?.provider === STOCK_CODEX_PROVIDER &&
    typeof model.api === "string" &&
    RESPONSES_APIS.has(model.api)
  );
}

function routeError(message: string): Error {
  return new Error(`stock openai-codex route failed: ${message}; no other provider was tried`);
}

function headerEntry(headers: Record<string, string>, name: string): string | undefined {
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase());
  return entry?.[1];
}

function setHeader(headers: Record<string, string>, name: string, value: string): void {
  const existing = Object.keys(headers).find((key) => key.toLowerCase() === name.toLowerCase());
  if (existing) delete headers[existing];
  headers[name] = value;
}

function requestHeaders(model: Model, auth: ProviderAuth) {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(model.headers ?? {})) {
    if (!["authorization", "chatgpt-account-id"].includes(name.toLowerCase()))
      setHeader(headers, name, value);
  }
  for (const [name, value] of Object.entries(auth.headers ?? {})) {
    if (value !== null) setHeader(headers, name, value);
    else {
      const existing = Object.keys(headers).find((key) => key.toLowerCase() === name.toLowerCase());
      if (existing) delete headers[existing];
    }
  }
  if (auth.apiKey && !headerEntry(headers, "authorization")) {
    setHeader(headers, "Authorization", `Bearer ${auth.apiKey}`);
  }
  const authorization = headerEntry(headers, "authorization");
  if (!authorization) throw routeError('missing an access token; run "/login openai-codex"');
  const accountId = headerEntry(headers, "chatgpt-account-id") ?? codexAccountId(authorization);
  if (!accountId?.trim())
    throw routeError('missing a valid ChatGPT account ID; run "/login openai-codex"');
  setHeader(headers, "chatgpt-account-id", accountId);
  setHeader(headers, "content-type", "application/json");
  if (!headerEntry(headers, "originator")) setHeader(headers, "originator", "pi");
  if (!headerEntry(headers, "version")) setHeader(headers, "version", "0.0.0");
  if (!headerEntry(headers, "user-agent")) setHeader(headers, "User-Agent", "pi-bites/web_run");
  return headers;
}

function searchUrlFromBase(baseUrl: string): string {
  const url = new URL(baseUrl);
  const base = url.pathname.replace(/\/+$/u, "");
  if (base.endsWith("/alpha/search")) return url.href;
  url.pathname = `${base.replace(/\/responses$/u, "")}${/\/(?:backend-api|api)$/u.test(base) ? "/codex" : ""}/alpha/search`;
  return url.href;
}

function rememberCitationSources(results: unknown[], sources: Map<string, string>): void {
  for (const result of results) {
    if (!result || typeof result !== "object") continue;
    const { ref_id: refId, url } = result as Record<string, unknown>;
    if (
      typeof refId !== "string" ||
      !/^[\w-]{1,80}$/u.test(refId) ||
      typeof url !== "string" ||
      url.length > 8192
    )
      continue;
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "http:" || parsed.protocol === "https:")
        sources.set(refId, parsed.href);
    } catch {
      // Ignore invalid URLs; citations still render a readable fallback.
    }
  }
  for (const ref of sources.keys()) {
    if (sources.size <= 1024) break;
    sources.delete(ref);
  }
}

export function renderCitationMarkers(
  markdown: string,
  sources?: ReadonlyMap<string, string>,
): string {
  // Bound expansion when a short reference repeats a long URL many times.
  let linkBudget = 64 * 1024;
  return markdown.replace(/cite([^]{1,1024})/gu, (_marker, payload: string) => {
    if (!sources) return "[web source]";
    const links = [...new Set(payload.split(""))].map((refId) => {
      const url = sources.get(refId);
      if (!url || url.length > linkBudget) return "[web source]";
      linkBudget -= url.length;
      return `[${refId}](<${url}>)`;
    });
    return [...new Set(links)].join(" ");
  });
}

export function createWebRunTool(): OwnedToolDefinition<
  typeof parameters,
  WebRunDetails,
  WebRunRenderState
> & {
  resetNavigationState(): void;
} {
  const sources = new Map<string, string>();
  let navigationId = randomUUID();
  let navigationCalls = 0;
  let navigationRoute: string | undefined;
  let generation = 0;
  let routeGeneration = 0;
  return {
    name: "web_run",
    label: "web_run",
    description:
      "Search the web and find images. Use open with a URL or reference ID; use click and find to navigate results. " +
      "Keep references for subsequent calls and cite the underlying URLs as Markdown links.",
    promptSnippet: "Search and navigate the web with explicit arguments",
    executionMode: "parallel",
    parameters,
    outputSchema: Type.String(),
    resetNavigationState() {
      generation++;
      sources.clear();
      navigationId = randomUUID();
      navigationCalls = 0;
      navigationRoute = undefined;
    },
    async execute(
      _toolCallId,
      params,
      signal,
      _onUpdate,
      ctx: ToolExecutionContext,
    ): Promise<AgentToolResult<WebRunDetails>> {
      // Snapshot ctx before auth. Session and account generations retire in-flight results.
      const executionGeneration = generation;
      const authRouteGeneration = routeGeneration;
      const { model, modelRegistry } = ctx;
      if (!model || !isWebRunAvailable(model))
        throw routeError("requires the active stock openai-codex Responses provider");
      const deadline = AbortSignal.timeout(60_000);
      const lifetime = signal ? AbortSignal.any([signal, deadline]) : deadline;
      const checkAbort = () => {
        if (lifetime.aborted)
          throw routeError(
            signal?.aborted ? "cancelled" : "web_run search timed out after 60 seconds",
          );
      };
      checkAbort();
      let auth: ProviderAuth;
      try {
        const resolved = await waitForOperation(
          modelRegistry.getProviderAuth(STOCK_CODEX_PROVIDER),
          lifetime,
        );
        if (!resolved) throw new Error("not logged in");
        if (resolved.source !== "OAuth") throw new Error("requires OAuth");
        auth = resolved.auth;
      } catch (error) {
        checkAbort();
        throw routeError(
          `authentication failed: ${error instanceof Error ? error.message : String(error)}; run "/login openai-codex"`,
        );
      }
      checkAbort();
      if (executionGeneration !== generation) throw routeError("search context changed");
      const headers = requestHeaders(model, auth);
      const url = searchUrlFromBase(auth.baseUrl ?? model.baseUrl);
      const routeKey = createHash("sha256")
        .update(
          JSON.stringify([
            url,
            model.id,
            Object.entries(headers).sort(([a], [b]) => a.localeCompare(b)),
          ]),
        )
        .digest("hex");
      if (authRouteGeneration !== routeGeneration && navigationRoute !== routeKey)
        throw routeError("search context changed");
      if (navigationRoute !== routeKey || navigationCalls >= MAX_NAVIGATION_CALLS) {
        routeGeneration++;
        sources.clear();
        navigationId = randomUUID();
        navigationCalls = 0;
        navigationRoute = routeKey;
      }
      const executionRouteGeneration = routeGeneration;
      navigationCalls++;
      const { settings, ...commands } = params;
      try {
        const output = await fetchSearch(
          url,
          headers,
          {
            id: navigationId,
            model: model.id,
            commands,
            settings: { ...settings, allowed_callers: ["direct"], external_web_access: true },
            max_output_tokens: 8000,
          },
          lifetime,
        );
        lifetime.throwIfAborted();
        if (executionGeneration !== generation || executionRouteGeneration !== routeGeneration)
          throw new Error("search context changed");
        rememberCitationSources(output.search_results, sources);
        // Resolve links before saving the result, not when rendering old messages.
        // A later navigation scope or account can reuse the same reference ID.
        const text = renderCitationMarkers(output.output_text, sources);
        return {
          content: [{ type: "text", text }],
          structuredContent: text,
          details: { route: "stock", webRun: output },
        };
      } catch (error) {
        checkAbort();
        throw routeError(error instanceof Error ? error.message : String(error));
      }
    },
    renderShell: "self",
    renderCall(args, theme, context) {
      const summary = summarizeWebRunCall(args);
      const component = context.state.call ?? new Box(0, 1);
      component.setPaddingX(context.outputPad);
      const background = context.isError
        ? "toolErrorBg"
        : context.isPartial
          ? "toolPendingBg"
          : "toolSuccessBg";
      component.setBgFn((text) => theme.bg(background, text));
      component.clear();
      component.addChild(
        new Text(theme.bold("Web") + (summary ? theme.fg("accent", ` ${summary}`) : ""), 0, 0),
      );
      context.state.call = component;
      return {
        // Box keeps at least one content column, even when the inset consumes the width.
        render: (width) => component.render(width).map((line) => fitLine(line, width)),
        invalidate: () => component.invalidate(),
      };
    },
    renderResult(result, { expanded }, theme, context) {
      const text = result.content.find((item) => item.type === "text")?.text;
      if (expanded && context.state.call && text) {
        context.state.call.addChild(new Spacer(1));
        context.state.call.addChild(
          new Text(
            sanitizeText(text)
              .split("\n")
              .map((line) => theme.fg("dim", line))
              .join("\n"),
            0,
            0,
          ),
        );
      }
      return new Container();
    },
  };
}
