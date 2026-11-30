type PatchAction = { type: "add" | "delete" | "update"; path: string; movePath?: string };

function normalizePath(path: string): string {
  return path
    .trim()
    .replace(/^@/, "")
    .replace(/^['"]|['"]$/g, "");
}

/** Read just the targets from a retired apply_patch call for history display. */
export function parsePatchActions(text: string): PatchAction[] | undefined {
  const lines = text.trim().split(/\r?\n/);
  if (lines[0] !== "*** Begin Patch" || lines.at(-1) !== "*** End Patch") return;
  const actions: PatchAction[] = [];
  const header = /^\*\*\* (Add|Delete|Update) File: (.+)$/;
  const end = lines.length - 1;
  for (let index = 1; index < end; ) {
    const match = header.exec(lines[index++] ?? "");
    if (!match?.[2]) return;
    const path = normalizePath(match[2]);
    if (!path) return;
    const type = match[1] === "Add" ? "add" : match[1] === "Delete" ? "delete" : "update";
    const action: PatchAction = { type, path };
    const possibleMove = lines[index];
    if (type === "update" && possibleMove?.startsWith("*** Move to: ")) {
      action.movePath = normalizePath(possibleMove.slice("*** Move to: ".length));
      if (!action.movePath) return;
      index++;
    }
    const bodyStart = index;
    if (type !== "delete") {
      for (
        let line;
        index < end && (line = lines[index]) !== undefined && !header.test(line);
        index++
      ) {
        if (type === "add" && !line.startsWith("+")) return;
      }
    }
    if (type === "update" && index === bodyStart) return;
    actions.push(action);
  }
  return actions.length ? actions : undefined;
}
