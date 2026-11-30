import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { getImageDimensions } from "@earendil-works/pi-tui";
import type { OwnedToolDefinition } from "../tool-execution.js";
import { Type } from "typebox";
import { fitLine, sanitizeSingleLine } from "../../shared/terminal-text.js";

const parameters = Type.Object(
  { path: Type.String({ description: "Path to the local image file" }) },
  { additionalProperties: false },
);

export interface ViewImageDetails {
  path: string;
}
const MAX_FILE_BYTES = 32 * 1024 * 1024;

async function loadImage(path: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  // O_NONBLOCK prevents opening a FIFO from hanging before fstat can reject it.
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  let bytes: Buffer;
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error("view_image requires a regular file");
    if (!stat.size || stat.size > MAX_FILE_BYTES)
      throw new Error("view_image file must be between 1 byte and 32 MiB");
    // Allocate from the validated size, not readFile: a file can grow after fstat.
    bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error("Image file changed while reading");
      offset += bytesRead;
    }
    const extra = Buffer.alloc(1);
    if ((await file.read(extra, 0, 1, bytes.length)).bytesRead)
      throw new Error("Image file grew while reading");
  } finally {
    await file.close();
  }
  const mimeType = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    ? "image/png"
    : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      ? "image/jpeg"
      : bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP"
        ? "image/webp"
        : undefined;
  if (!mimeType) throw new Error("view_image supports PNG, JPEG, and WebP only (not GIF)");
  const dimensions = getImageDimensions(bytes.toString("base64"), mimeType);
  if (
    !dimensions ||
    !dimensions.widthPx ||
    !dimensions.heightPx ||
    dimensions.widthPx > 4096 ||
    dimensions.heightPx > 4096
  )
    throw new Error("Invalid image or dimensions exceed 4096 pixels");
  await new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted();
    const worker = new Worker(new URL("./decode-worker.mjs", import.meta.url), {
      workerData: { bytes, mimeType },
    });
    let finished = false;
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      void worker.terminate();
      if (error) reject(error);
      else resolve();
    };
    const abort = () => finish(new Error("view_image aborted"));
    const timer = setTimeout(
      () => finish(new Error("Image decoding timed out after 10 seconds")),
      10000,
    );
    signal?.addEventListener("abort", abort, { once: true });
    worker.once("message", (result: { error?: string }) =>
      finish(result.error ? new Error(`Invalid image: ${result.error}`) : undefined),
    );
    worker.once("error", finish);
    worker.once("exit", () => finish(new Error("Image decoder stopped without a result")));
  });
  signal?.throwIfAborted();
  return { type: "image" as const, data: bytes.toString("base64"), mimeType };
}

function normalizeImagePath(path: string): string {
  return path.startsWith("@") ? path.slice(1) : path;
}

export function createViewImageTool(): OwnedToolDefinition<typeof parameters, ViewImageDetails> {
  return {
    name: "view_image",
    label: "view_image",
    description: "Decode and view a local PNG, JPEG, or WebP image, preserving its original bytes.",
    promptSnippet: "Decode and view a local image file",
    parameters,
    outputSchema: Type.Object({ image_url: Type.String(), detail: Type.Literal("original") }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const cwd = ctx.cwd;
      const path = normalizeImagePath(params.path);
      const image = await loadImage(resolve(cwd, path), signal);
      return {
        content: [image],
        structuredContent: {
          image_url: `data:${image.mimeType};base64,${image.data}`,
          detail: "original",
        },
        details: { path },
      };
    },
    renderCall(args, theme) {
      const path = sanitizeSingleLine(args.path);
      const summary = theme.bold("View") + theme.fg("accent", path ? ` ${path}` : " ...");
      return {
        render: (width: number) => [fitLine(summary, width)],
        invalidate() {},
      };
    },
  };
}
