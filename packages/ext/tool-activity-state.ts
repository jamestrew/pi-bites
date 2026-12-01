import type { AssistantMessage } from "@earendil-works/pi-ai";

export function isActivityTool(name: string): name is "read" | "ls" {
  return name === "read" || name === "ls";
}

type Status = "pending" | "complete" | "standalone";
type Batch = { members: Array<Member | undefined> };
type Member = {
  id: string;
  name: "read" | "ls";
  status: Status;
  finalized?: boolean;
  batch: Batch;
  group?: ActivityGroup;
};

export type ActivityGroup = {
  anchor: string;
  size: number;
  pending: boolean;
  reads: number;
  open: boolean;
};

export class ToolActivity {
  #members = new Map<string, Member>();
  #ambiguousIds = new Set<string>();
  #draft?: Batch;
  #openNewGroups = false;

  constructor(private readonly wrappedRows: Set<string>) {}

  forgetAmbiguousRows() {
    for (const id of this.#ambiguousIds) this.wrappedRows.delete(id);
  }

  hasCall(id: string) {
    return this.#members.has(id);
  }

  attachmentChanged(id: string) {
    const member = this.#members.get(id);
    if (member) this.#project(member.batch);
  }

  assistant(message: AssistantMessage, final: boolean, restored = false) {
    const batch = this.#draft ?? { members: [] };
    const previous = new Map(batch.members.flatMap((item) => (item ? [[item.id, item]] : [])));
    for (const id of previous.keys()) this.#members.delete(id);
    const stopped = message.stopReason === "aborted" || message.stopReason === "error";
    batch.members = message.content.map((part) => {
      if (part.type !== "toolCall" || !part.id || !isActivityTool(part.name)) return undefined;
      const member: Member = previous.get(part.id) ?? {
        id: part.id,
        name: part.name,
        status: restored ? "standalone" : "pending",
        batch,
      };
      const earlier = this.#members.get(member.id);
      if (stopped || earlier) {
        member.status = "standalone";
        member.finalized = true;
      }
      if (earlier) {
        // Pi exposes only the call ID to renderers. Leave both rows visible if it repeats.
        this.#ambiguousIds.add(member.id);
        earlier.status = "standalone";
        earlier.finalized = true;
        if (earlier.batch !== batch) this.#project(earlier.batch);
      }
      this.#members.set(member.id, member);
      return member;
    });
    this.#project(batch);
    this.#draft = final ? undefined : batch;
  }

  result(id: string, status: Status, finalized = false) {
    const member = this.#members.get(id);
    if (!member || member.finalized) return;
    member.finalized = finalized;
    if (member.status !== status) {
      member.status = status;
      this.#project(member.batch);
    }
  }

  settle() {
    this.#draft = undefined;
    const changed = new Set<Batch>();
    for (const member of this.#members.values()) {
      if (member.status === "pending") {
        member.status = "standalone";
        member.finalized = true;
        changed.add(member.batch);
      }
    }
    for (const batch of changed) this.#project(batch);
  }

  groupFor(id: string) {
    return this.#members.get(id)?.group;
  }

  toggleAll() {
    const groups = new Set<ActivityGroup>();
    for (const member of this.#members.values()) if (member.group) groups.add(member.group);
    const open = [...groups].some((group) => !group.open);
    for (const group of groups) group.open = open;
    this.#openNewGroups = open;
  }

  #project(batch: Batch) {
    let run: Member[] = [];
    const flush = () => {
      const first = run[0];
      if (first && run.length > 1) {
        const group: ActivityGroup = {
          anchor: first.id,
          size: run.length,
          reads: run.filter((member) => member.name === "read").length,
          pending: run.some((member) => member.status === "pending"),
          open: first.group?.open ?? this.#openNewGroups,
        };
        for (const member of run) member.group = group;
      } else if (first) {
        first.group = undefined;
      }
      run = [];
    };
    for (const member of batch.members) {
      if (member && member.status !== "standalone" && this.wrappedRows.has(member.id)) {
        run.push(member);
      } else {
        flush();
        if (member) member.group = undefined;
      }
    }
    flush();
  }
}
