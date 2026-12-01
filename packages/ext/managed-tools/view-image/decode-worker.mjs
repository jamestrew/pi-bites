import { readFileSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";

if (!parentPort) throw new Error("Image decoder requires a worker thread");

// Each still decoder may copy its RGBA output out of linear memory once. That
// copy comes from a range in the heap, so a 64 MiB heap bounds both to 128 MiB
// together even when the dimensions in an input header are false.
const MAX_PAGES = 1024;

// jSquash accepts caller-supplied WASM but has no decoder limit option. Set the
// maximum on its single defined memory before instantiation.
/** @param {Buffer} bytes */
function boundedWasm(bytes) {
  let offset = 8;
  function uint() {
    let value = 0,
      shift = 0,
      byte;
    do {
      if (shift > 28) throw new Error("Invalid WASM integer");
      byte = bytes.readUInt8(offset++);
      value |= (byte & 127) << shift;
      shift += 7;
    } while (byte & 128);
    return value;
  }
  while (offset < bytes.length) {
    const start = offset;
    const section = bytes[offset++];
    const length = uint();
    const end = offset + length;
    if (section === 5) {
      const count = uint(),
        flags = uint(),
        minimum = uint();
      const maximum = flags === 1 ? uint() : MAX_PAGES;
      if (count !== 1 || (flags !== 0 && flags !== 1) || minimum > MAX_PAGES || offset !== end)
        throw new Error("Unsupported decoder WASM memory declaration");
      const cap = Math.min(maximum, MAX_PAGES);
      /** @param {number} n */
      const encode = (n) => {
        const parts = [];
        do {
          const part = n & 127;
          n >>>= 7;
          parts.push(part | (n ? 128 : 0));
        } while (n);
        return parts;
      };
      const memory = [1, 1, ...encode(minimum), ...encode(cap)];
      return Buffer.concat([
        bytes.subarray(0, start),
        Buffer.from([5, ...encode(memory.length), ...memory]),
        bytes.subarray(end),
      ]);
    }
    offset = end;
  }
  throw new Error("Decoder WASM has no bounded memory");
}

/** @param {string} entry @param {string} asset */
function wasmBytes(entry, asset) {
  return Uint8Array.from(boundedWasm(readFileSync(new URL(asset, import.meta.resolve(entry)))));
}

/** @param {unknown} decoded */
function validateDimensions(decoded) {
  const dimensions = /** @type {{width: number, height: number} | null | undefined} */ (decoded);
  if (
    !dimensions?.width ||
    !dimensions.height ||
    dimensions.width > 4096 ||
    dimensions.height > 4096
  )
    throw new Error("Invalid image or dimensions exceed 4096 pixels");
}

// MozJPEG normally substitutes an EOI marker and returns pixels on truncated
// input. Treat its decoder warnings as failed validation instead.
/** @param {string} message */
function rejectWarning(message) {
  throw new Error(message);
}

try {
  const { bytes, mimeType } = /** @type {{bytes: Uint8Array<ArrayBuffer>, mimeType: string}} */ (
    workerData
  );
  const { buffer, byteOffset, byteLength } = bytes;
  const input =
    byteOffset === 0 && buffer.byteLength === byteLength
      ? buffer
      : buffer.slice(byteOffset, byteOffset + byteLength);
  if (mimeType === "image/png") {
    const decoder = await import("@jsquash/png/decode.js");
    await decoder.init(wasmBytes("@jsquash/png/decode.js", "codec/pkg/squoosh_png_bg.wasm"));
    validateDimensions(await decoder.default(input));
  } else if (mimeType === "image/jpeg") {
    const decoder = await import("@jsquash/jpeg/decode.js");
    const options = {
      noInitialRun: true,
      wasmBinary: wasmBytes("@jsquash/jpeg/decode.js", "codec/dec/mozjpeg_dec.wasm"),
      printErr: rejectWarning,
    };
    await decoder.init(options);
    validateDimensions(await decoder.default(input));
  } else if (mimeType === "image/webp") {
    const data = Buffer.from(input);
    if (data.toString("latin1", 12, 16) === "VP8X" && ((data[20] ?? 0) & 2) !== 0)
      throw new Error("Animated WebP is not supported");
    const decoder = await import("@jsquash/webp/decode.js");
    const options = {
      noInitialRun: true,
      wasmBinary: wasmBytes("@jsquash/webp/decode.js", "codec/dec/webp_dec.wasm"),
    };
    await decoder.init(options);
    validateDimensions(await decoder.default(input));
  } else {
    throw new Error("Unsupported decoder input");
  }
  parentPort.postMessage({});
} catch (error) {
  parentPort.postMessage({ error: error instanceof Error ? error.message : String(error) });
}
