import { readFileSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";

if (!parentPort) throw new Error("Image decoder requires a worker thread");

const MAX_PAGES = 2048; // 128 MiB of decoder memory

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

/** The still decoder accepts ANMF payloads wrapped as standalone WebP images.
 * @param {Buffer} data */
function* webpFrames(data) {
  const end = data.readUInt32LE(4) + 8;
  const canvasWidth = data.readUIntLE(24, 3) + 1;
  const canvasHeight = data.readUIntLE(27, 3) + 1;
  if (data.readUInt32LE(16) !== 10 || end > data.length || end < 30)
    throw new Error("Invalid WebP animation header");
  let animationHeader = false;
  let frames = 0;
  for (let offset = 30; offset < end; ) {
    if (offset + 8 > end) throw new Error("Truncated WebP chunk");
    const type = data.toString("ascii", offset, offset + 4);
    const size = data.readUInt32LE(offset + 4);
    const start = offset + 8;
    const next = start + size;
    offset = next + (size % 2);
    if (offset > end) throw new Error("Truncated WebP chunk");
    if (type === "ANIM") {
      if (animationHeader || size !== 6) throw new Error("Invalid WebP animation header");
      animationHeader = true;
    }
    if (type !== "ANMF") continue;
    if (!animationHeader || size < 24) throw new Error("Invalid WebP frame header");
    const x = data.readUIntLE(start, 3) * 2;
    const y = data.readUIntLE(start + 3, 3) * 2;
    const width = data.readUIntLE(start + 6, 3) + 1;
    const height = data.readUIntLE(start + 9, 3) + 1;
    if (x + width > canvasWidth || y + height > canvasHeight)
      throw new Error("WebP frame is outside the canvas");
    const payload = start + 16;
    const alpha = data.toString("ascii", payload, payload + 4) === "ALPH";
    const headerSize = alpha ? 30 : 12;
    const still = Buffer.alloc(headerSize + next - payload);
    still.write("RIFF", 0);
    still.writeUInt32LE(still.length - 8, 4);
    still.write("WEBP", 8);
    if (alpha) {
      still.write("VP8X", 12);
      still.writeUInt32LE(10, 16);
      still[20] = 0x10;
      still.writeUIntLE(width - 1, 24, 3);
      still.writeUIntLE(height - 1, 27, 3);
    }
    data.copy(still, headerSize, payload, next);
    frames++;
    yield { input: still.buffer, width, height };
  }
  if (!frames) throw new Error("WebP animation has no frames");
}

/** Only dimensions matter; the codec declarations refer to the browser's ImageData type.
 * @param {unknown} decoded */
function decodedDimensions(decoded) {
  const dimensions = /** @type {{width: number, height: number} | null | undefined} */ (decoded);
  if (
    !dimensions?.width ||
    !dimensions.height ||
    dimensions.width > 4096 ||
    dimensions.height > 4096
  )
    throw new Error("Invalid image or dimensions exceed 4096 pixels");
  return { width: dimensions.width, height: dimensions.height };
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
    decodedDimensions(await decoder.default(input));
  } else if (mimeType === "image/jpeg") {
    const decoder = await import("@jsquash/jpeg/decode.js");
    const options = {
      noInitialRun: true,
      wasmBinary: wasmBytes("@jsquash/jpeg/decode.js", "codec/dec/mozjpeg_dec.wasm"),
    };
    await decoder.init(options);
    decodedDimensions(await decoder.default(input));
  } else if (mimeType === "image/webp") {
    const decoder = await import("@jsquash/webp/decode.js");
    const options = {
      noInitialRun: true,
      wasmBinary: wasmBytes("@jsquash/webp/decode.js", "codec/dec/webp_dec.wasm"),
    };
    await decoder.init(options);
    const data = Buffer.from(input);
    if (data.toString("ascii", 12, 16) === "VP8X" && ((data[20] ?? 0) & 2) !== 0) {
      for (const frame of webpFrames(data)) {
        const decoded = decodedDimensions(await decoder.default(frame.input));
        if (decoded.width !== frame.width || decoded.height !== frame.height)
          throw new Error("WebP frame dimensions disagree with its header");
      }
    } else {
      decodedDimensions(await decoder.default(input));
    }
  } else {
    throw new Error("Unsupported decoder input");
  }
  parentPort.postMessage({});
} catch (error) {
  parentPort.postMessage({ error: error instanceof Error ? error.message : String(error) });
}
