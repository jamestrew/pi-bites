import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { crc32, deflateSync } from "node:zlib";
import { defineTool, initTheme, ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createViewImageTool } from "./view-image/tool.js";
const fixtures = {
  png: "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGNkZGJmYGAAAAAqAAjaWO5EAAAAAElFTkSuQmCC",
  jpeg: "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDwGiiimI//2Q==",
  webp: "UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoCAAEAAUAmJaQAA3AA/v0gUAA=",
  gif: "R0lGODdhAgABAIEAAAECAwAAAAAAAAAAACwAAAAAAgABAAAIBQABAAgIADs=",
  animatedGif:
    "R0lGODlhAQABAIEAAAECAwAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAQABAAAIBAABBAQAIfkEAQoAAQAsAAAAAAEAAQCBBAUGAAAAAAAAAAAACAQAAQQEADs=",
  bmp: "Qk0+AAAAAAAAADYAAAAoAAAAAgAAAAEAAAABABgAAAAAAAgAAADEDgAAxA4AAAAAAAAAAAAAAwIBAwIBAAA=",
} as const;
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function harness() {
  const cwd = mkdtempSync(join(tmpdir(), "view-image-"));
  dirs.push(cwd);
  const tool = createViewImageTool();
  return {
    cwd,
    run: (path: string, signal?: AbortSignal) =>
      tool.execute("call", { path }, signal, undefined, { cwd } as never),
  };
}
function rgbaPng(width: number, height: number) {
  const chunk = (type: string, data: Buffer) => {
    const bytes = Buffer.alloc(12 + data.length);
    bytes.writeUInt32BE(data.length);
    bytes.write(type, 4);
    data.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6; // RGBA, 8 bits per channel
  return Buffer.concat([
    Buffer.from(fixtures.png, "base64").subarray(0, 8),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.alloc(height * (1 + width * 4)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

describe("view_image", () => {
  test.each(["png", "jpeg", "webp"] as const)(
    "validates %s and preserves bytes independently of filename",
    async (format) => {
      const h = harness();
      const bytes = Buffer.from(fixtures[format], "base64");
      writeFileSync(join(h.cwd, "unknown.file"), bytes);
      const image = await h.run("@unknown.file");
      expect(image.content).toEqual([
        { type: "image", mimeType: `image/${format}`, data: fixtures[format] },
      ]);
    },
  );
  test.each(["gif", "animatedGif", "bmp"] as const)(
    "rejects %s rather than converting",
    async (format) => {
      const h = harness();
      writeFileSync(join(h.cwd, "fixture"), Buffer.from(fixtures[format], "base64"));
      await expect(h.run("fixture")).rejects.toThrow(/PNG, JPEG, and WebP only/);
    },
  );
  test("rejects animated WebP rather than validating just one frame", async () => {
    const h = harness();
    // Two lossy VP8 frames with alpha.
    const data =
      "UklGRtwAAABXRUJQVlA4WAoAAAASAAAAAQAAAQAAQU5JTQYAAAD/////AABBTk1GVgAAAAAAAAAAAAEAAAEAAMgAAAJBTFBIBQAAAACAgICAAFZQOCAwAAAA0AEAnQEqAgACAAIANCWgAnS6AfgAA7AA/vDEC/8guWF1yNf/ID/kB/yA//jyAAAAQU5NRlIAAAAAAAAAAAABAAABAADIAAACQUxQSAUAAAAAcHBwcABWUDggLAAAAJABAJ0BKgIAAgACADQloAJ0ugADmAD+9+Sf/4U1/4kL/4kL/wpr18AU8SAA";
    const bytes = Buffer.from(data, "base64");
    writeFileSync(join(h.cwd, "animated.webp"), bytes);
    await expect(h.run("animated.webp")).rejects.toThrow(/Animated WebP is not supported/);
  });
  test("preserves legal JPEG marker fill and rejects truncated scans", async () => {
    const h = harness();
    const jpeg = Buffer.from(fixtures.jpeg, "base64");
    const sof = jpeg.indexOf(Buffer.from([0xff, 0xc0]));
    expect(sof).toBeGreaterThan(0);
    const filled = Buffer.concat([jpeg.subarray(0, sof), Buffer.from([0xff]), jpeg.subarray(sof)]);
    writeFileSync(join(h.cwd, "fill.jpg"), filled);
    expect((await h.run("fill.jpg")).content).toEqual([
      { type: "image", mimeType: "image/jpeg", data: filled.toString("base64") },
    ]);
    for (const truncated of [
      jpeg.subarray(0, -2),
      Buffer.concat([jpeg.subarray(0, -8), jpeg.subarray(-2)]),
    ]) {
      writeFileSync(join(h.cwd, "truncated.jpg"), truncated);
      await expect(h.run("truncated.jpg")).rejects.toThrow(/Invalid image/);
    }
  });
  test("bounds decoding independently of the encoded bytes and dimension caps", async () => {
    const h = harness();
    const png = rgbaPng(2048, 2048);
    writeFileSync(join(h.cwd, "bounded.png"), png);
    expect((await h.run("bounded.png")).content).toEqual([
      { type: "image", mimeType: "image/png", data: png.toString("base64") },
    ]);
    writeFileSync(join(h.cwd, "over-budget.png"), rgbaPng(4096, 4096));
    await expect(h.run("over-budget.png")).rejects.toThrow(/Invalid image/);
  });
  test("rejects oversized, nonregular, malformed and overdimensioned files", async () => {
    const h = harness();
    writeFileSync(join(h.cwd, "large"), "");
    truncateSync(join(h.cwd, "large"), 32 * 1024 * 1024 + 1);
    await expect(h.run("large")).rejects.toThrow(/32 MiB/);
    await expect(h.run(".")).rejects.toThrow(/regular file/);
    const invalid = Buffer.from(fixtures.png, "base64");
    invalid.fill(0, 40, 50);
    writeFileSync(join(h.cwd, "bad"), invalid);
    await expect(h.run("bad")).rejects.toThrow(/Invalid image/);
    writeFileSync(join(h.cwd, "huge"), rgbaPng(4097, 1));
    await expect(h.run("huge")).rejects.toThrow(/4096/);
  });
  test("snapshots cwd and cancels decoding without a provider request", async () => {
    const h = harness();
    writeFileSync(join(h.cwd, "fixture"), Buffer.from(fixtures.png, "base64"));
    let stale = false;
    const ctx = {
      get cwd() {
        if (stale) throw new Error("stale context");
        return h.cwd;
      },
    };
    const result = createViewImageTool().execute(
      "call",
      { path: "fixture" },
      undefined,
      undefined,
      ctx as never,
    );
    stale = true;
    expect((await result).content[0]).toMatchObject({ type: "image" });
    const abort = new AbortController();
    const pending = h.run("fixture", abort.signal);
    abort.abort();
    await expect(pending).rejects.toThrow(/abort/i);
  });
  test("renders one compact, TUI-safe path scanline and exposes only path", () => {
    const tool = createViewImageTool();
    expect(Object.keys(tool.parameters.properties)).toEqual(["path"]);
    const fg = vi.fn((_role: string, text: string) => `\u001b[36m${text}\u001b[39m`);
    const bold = vi.fn((text: string) => `\u001b[1m${text}\u001b[22m`);
    const component = tool.renderCall!(
      { path: "images/cat.png\nignored" },
      { fg, bold } as never,
      { cwd: "/project" } as never,
    );
    expect(component.render(80)).toEqual([
      "\u001b[1mView\u001b[22m\u001b[36m images/cat.png ignored\u001b[39m",
    ]);
    expect(bold).toHaveBeenCalledWith("View");
    expect(fg).toHaveBeenCalledWith("accent", " images/cat.png ignored");
    expect(component.render(12)).toHaveLength(1);
    expect(stripVTControlCharacters(component.render(12)[0]!)).toMatch(/^View .*…$/);
    expect(tool.renderResult).toBeUndefined();
  });

  test("uses Pi's inline-image rendering and capability-aware text fallback", async () => {
    // Capability state must belong to the TUI instance used by ToolExecutionComponent.
    const requireFromPi = createRequire(import.meta.resolve("@earendil-works/pi-coding-agent"));
    const { getCapabilities, setCapabilities }: typeof import("@earendil-works/pi-tui") =
      await import(pathToFileURL(requireFromPi.resolve("@earendil-works/pi-tui")).href);
    initTheme("dark");
    const previousCapabilities = getCapabilities();
    const image = {
      type: "image",
      mimeType: "image/png",
      data: "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGNkZGJmYGAAAAAqAAjaWO5EAAAAAElFTkSuQmCC",
    } as const;
    const tool = defineTool(createViewImageTool());
    const render = () => {
      const component = new ToolExecutionComponent(
        "view_image",
        "call",
        { path: "images/cat.png" },
        { showImages: true },
        tool,
        { requestRender() {} } as never,
        "/project",
      );
      component.updateResult({ content: [image], details: {}, isError: false });
      return component.render(80).join("\n");
    };

    try {
      setCapabilities({ images: null, trueColor: false, hyperlinks: false });
      const fallback = stripVTControlCharacters(render());
      expect(fallback).toContain("View images/cat.png");
      expect(fallback).toContain("[Image: [image/png] 2x1]");

      setCapabilities({ images: "iterm2", trueColor: true, hyperlinks: false });
      const inline = render();
      expect(inline).toContain("\u001b]1337;File=inline=1");
      expect(stripVTControlCharacters(inline)).not.toContain("[Image:");

      const failed = new ToolExecutionComponent(
        "view_image",
        "failed-call",
        { path: "images/bad.txt" },
        { showImages: true },
        tool,
        { requestRender() {} } as never,
        "/project",
      );
      failed.markExecutionStarted();
      failed.setArgsComplete();
      failed.updateResult({
        content: [{ type: "text", text: "invalid or unsupported image" }],
        details: {},
        isError: true,
      });
      failed.setExpanded(true);
      const failure = stripVTControlCharacters(failed.render(80).join("\n"));
      expect(failure.match(/View images\/bad\.txt/g)).toHaveLength(1);
      expect(failure.match(/invalid or unsupported image/g)).toHaveLength(1);
      expect(failure).not.toContain("[Image:");
    } finally {
      setCapabilities(previousCapabilities);
    }
  });
});
