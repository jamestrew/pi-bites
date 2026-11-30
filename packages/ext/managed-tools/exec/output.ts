import { randomBytes } from "node:crypto";

const DEFAULT_MAX_OUTPUT_TOKENS = 10_000;
const TRUNCATION_NOTICE = "[Earlier output truncated]\n";

export interface ExecOutputSessionState {
  buffer: string;
  bufferStartOffset: number;
  emittedOffset: number;
}

function maxCharsForTokens(maxOutputTokens = DEFAULT_MAX_OUTPUT_TOKENS): number {
  return Math.min(1024 * 1024, Math.max(0, maxOutputTokens * 4));
}

interface PipeOutputNormalizer {
  write(text: string): string;
  end(): string;
}

type TerminalSequence =
  | "normal"
  | "escape"
  | "csi"
  | "osc"
  | "osc-escape"
  | "string"
  | "string-escape";

/** Normalize CRLF and terminal sequences even when split across pipe chunks. */
export function createPipeOutputNormalizer(): PipeOutputNormalizer {
  let sequence: TerminalSequence = "normal";
  let pendingCarriageReturn = false;

  function write(text: string): string {
    let output = "";
    const emitNormal = (char: string): void => {
      if (pendingCarriageReturn) {
        output += "\n";
        pendingCarriageReturn = false;
        if (char === "\n") return;
      }
      if (char === "\r") {
        pendingCarriageReturn = true;
        return;
      }
      const code = char.codePointAt(0);
      if (code === undefined) return;
      if (code === 0x09 || code === 0x0a) {
        output += char;
        return;
      }
      if (code <= 0x1f || (code >= 0xfff9 && code <= 0xfffb)) return;
      output += char;
    };

    for (const char of text) {
      const code = char.codePointAt(0) ?? 0;
      if (sequence === "normal") {
        if (char === "\u001B") sequence = "escape";
        else emitNormal(char);
      } else if (sequence === "escape") {
        if (char === "[") sequence = "csi";
        else if (char === "]") sequence = "osc";
        else if (char === "P" || char === "_" || char === "X" || char === "^") sequence = "string";
        else {
          sequence = "normal";
          if (code < 0x40 || code > 0x5f) emitNormal(char);
        }
      } else if (sequence === "csi") {
        if (code >= 0x40 && code <= 0x7e) sequence = "normal";
      } else if (sequence === "osc") {
        if (char === "\u0007") sequence = "normal";
        else if (char === "\u001B") sequence = "osc-escape";
      } else if (sequence === "osc-escape") {
        sequence = char === "\\" ? "normal" : char === "\u001B" ? "osc-escape" : "osc";
      } else if (sequence === "string") {
        if (char === "\u001B") sequence = "string-escape";
      } else {
        sequence = char === "\\" ? "normal" : char === "\u001B" ? "string-escape" : "string";
      }
    }
    return output;
  }

  return {
    write,
    end() {
      const output = pendingCarriageReturn ? "\n" : "";
      pendingCarriageReturn = false;
      sequence = "normal";
      return output;
    },
  };
}

export function truncateToTail(
  text: string,
  maxChars: number,
): { output: string; removed: number } {
  let start = Math.max(0, text.length - maxChars);
  if (start > 0 && start < text.length && /[\uDC00-\uDFFF]/.test(text.charAt(start))) start += 1;
  return { output: text.slice(start), removed: start };
}

export function generateChunkId(): string {
  return randomBytes(3).toString("hex");
}

function truncateOutput(
  text: string,
  maxOutputTokens?: number,
  originalCharCount = text.length,
): { output: string; original_token_count?: number | undefined } {
  if (text.length === 0 && originalCharCount === 0) return { output: "" };
  const maxChars = maxCharsForTokens(maxOutputTokens);
  const originalTokenCount = Math.ceil(Math.max(text.length, originalCharCount) / 4);
  if (text.length <= maxChars && originalCharCount <= maxChars)
    return { output: text, original_token_count: originalTokenCount };
  const notice = maxChars >= TRUNCATION_NOTICE.length ? TRUNCATION_NOTICE : "";
  const tailChars = Math.max(0, maxChars - notice.length);
  return {
    output: notice + (tailChars === 0 ? "" : truncateToTail(text, tailChars).output),
    original_token_count: originalTokenCount,
  };
}

function outputSince(
  session: ExecOutputSessionState,
  offset: number,
): { text: string; originalCharCount: number; endOffset: number } {
  const endOffset = session.bufferStartOffset + session.buffer.length;
  const startOffset = Math.max(offset, session.bufferStartOffset);
  return {
    text: session.buffer.slice(startOffset - session.bufferStartOffset),
    originalCharCount: Math.max(0, endOffset - offset),
    endOffset,
  };
}

export function consumeOutput(
  session: ExecOutputSessionState,
  maxOutputTokens?: number,
): { output: string; original_token_count?: number | undefined } {
  const output = outputSince(session, session.emittedOffset);
  session.emittedOffset = output.endOffset;
  return truncateOutput(output.text, maxOutputTokens, output.originalCharCount);
}

export function peekOutputSince(
  session: ExecOutputSessionState,
  baselineOffset: number,
  maxOutputTokens?: number,
): { output: string; original_token_count?: number | undefined } {
  const output = outputSince(session, baselineOffset);
  return truncateOutput(output.text, maxOutputTokens, output.originalCharCount);
}
