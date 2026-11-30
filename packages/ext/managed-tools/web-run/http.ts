import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { getCACertificates } from "node:tls";
// An npm alias uses the installed dispatcher under Bun, not Bun's "undici" shim.
import { EnvHttpProxyAgent, fetch } from "undici-node";

const MAX_RESPONSE_BYTES = 6 * 1024 * 1024;
export interface SearchOutput {
  output_text: string;
  search_results: unknown[];
}

/** Keep the subprocess's proxy/CA environment without replacing Pi's global transport. */
export async function fetchSearch(
  url: string,
  headers: Record<string, string>,
  body: object,
  signal: AbortSignal,
): Promise<SearchOutput> {
  const ca = [...getCACertificates("default")];
  for (const file of new Set([process.env.SSL_CERT_FILE, process.env.NIX_SSL_CERT_FILE]))
    if (file) ca.push(readFileSync(file, "utf8"));
  if (process.env.SSL_CERT_DIR) {
    for (const directory of process.env.SSL_CERT_DIR.split(":")) {
      for (const file of readdirSync(directory)) {
        if (/\.(pem|crt|\d+)$/.test(file)) ca.push(readFileSync(join(directory, file), "utf8"));
      }
    }
  }
  // Match the retired client: scheme-specific proxy, then ALL_PROXY. In particular,
  // HTTP_PROXY alone must not send an HTTPS request through that proxy.
  const env = process.env;
  const https = new URL(url).protocol === "https:";
  const proxy =
    (https ? env.https_proxy || env.HTTPS_PROXY : env.http_proxy || env.HTTP_PROXY) ||
    env.all_proxy ||
    env.ALL_PROXY ||
    "";
  const tls = { ca, timeout: 15_000 };
  const dispatcher = new EnvHttpProxyAgent({
    httpProxy: https ? "" : proxy,
    httpsProxy: https ? proxy : "",
    connect: tls,
    requestTls: tls,
    proxyTls: tls,
  });
  try {
    const response = await fetch(url, {
      method: "POST",
      headers,
      dispatcher,
      signal,
      redirect: "error",
      body: JSON.stringify(body),
    });
    if (Number(response.headers.get("content-length")) > MAX_RESPONSE_BYTES)
      throw new Error(`web_run search response exceeded ${MAX_RESPONSE_BYTES} bytes`);
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for await (const chunk of (response.body as AsyncIterable<Uint8Array> | null) ?? []) {
      bytes += chunk.length;
      if (bytes > MAX_RESPONSE_BYTES)
        throw new Error(`web_run search response exceeded ${MAX_RESPONSE_BYTES} bytes`);
      chunks.push(chunk);
    }
    const responseText = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${responseText.slice(0, 2000)}`);
    const value = JSON.parse(responseText) as { output?: unknown; results?: unknown } | null;
    if (typeof value?.output !== "string" || !value.output.trim())
      throw new Error("search response has no output");
    return {
      output_text: value.output,
      search_results: Array.isArray(value.results) ? value.results : [],
    };
  } finally {
    await dispatcher.destroy();
  }
}
