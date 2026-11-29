import { readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { SUBAGENT_METADATA_ENTRY } from "../subagents/metadata.js";
import { readLocalRecords } from "../usage-files.js";
import { measureUsage, summarizeMeasurements } from "./usage-measurement.js";

export type MainAgentUsage = ReturnType<typeof summarizeMeasurements>;

interface SessionRow {
  type?: string;
  id?: string;
  timestamp?: string;
  parentSession?: unknown;
  customType?: string;
  message?: { role?: string; usage?: unknown };
}

async function* sessionFiles(dir: string): AsyncGenerator<string> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) yield* sessionFiles(file);
    else if (entry.isFile() && entry.name.endsWith(".jsonl")) yield file;
  }
}

async function assistantEntryIds(file: string): Promise<Set<string> | undefined> {
  const rows = readLocalRecords(file);
  const { value } = await rows.next();
  if ((value as SessionRow | undefined)?.type !== "session") {
    await rows.return(undefined);
    return undefined;
  }
  const ids = new Set<string>();
  for await (const value of rows) {
    const row = value as SessionRow | null;
    if (row?.type !== "message" || row.message?.role !== "assistant") continue;
    if (!row.id) return undefined;
    ids.add(row.id);
  }
  return ids;
}

/** Count work across the whole session file, including inactive and compacted branches. */
export async function readMainAgentUsage(
  directories: readonly string[],
  sessionIds: ReadonlySet<string>,
): Promise<Map<string, MainAgentUsage>> {
  const sessions = new Map<string, MainAgentUsage>();
  if (!sessionIds.size) return sessions;
  for (const dir of directories) {
    for await (const file of sessionFiles(dir)) {
      const rows = readLocalRecords(file);
      const { value } = await rows.next();
      const header = value as SessionRow | undefined;
      if (
        header?.type !== "session" ||
        !header.id ||
        !sessionIds.has(header.id) ||
        sessions.has(header.id)
      ) {
        await rows.return(undefined);
        continue;
      }

      const { parentSession } = header;
      if (parentSession !== undefined && (typeof parentSession !== "string" || !parentSession)) {
        await rows.return(undefined);
        continue;
      }
      const createdAt = Date.parse(header.timestamp ?? "");
      const inheritedIds = parentSession
        ? await assistantEntryIds(resolve(dirname(file), parentSession))
        : undefined;
      const tokens: (number | null)[] = [];
      let child = false;
      for await (const value of rows) {
        const row = value as SessionRow | null;
        if (row?.type === "custom" && row.customType === SUBAGENT_METADATA_ENTRY) child = true;
        if (row?.type !== "message" || row.message?.role !== "assistant") continue;
        // Forks and clones preserve entry IDs. If the parent file moved, fall back
        // to creation time and flag entries whose origin cannot be established.
        if (inheritedIds && row.id) {
          if (inheritedIds.has(row.id)) continue;
        } else if (parentSession) {
          const insertedAt = Date.parse(row.timestamp ?? "");
          if (
            !Number.isFinite(insertedAt) ||
            !Number.isFinite(createdAt) ||
            insertedAt === createdAt
          ) {
            tokens.push(null);
            continue;
          }
          if (insertedAt < createdAt) continue;
        }
        tokens.push(measureUsage(row.message.usage).tokens);
      }
      if (!child) sessions.set(header.id, summarizeMeasurements(tokens));
    }
  }
  return sessions;
}
