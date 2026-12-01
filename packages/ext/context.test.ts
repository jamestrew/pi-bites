import {
  formatSkillsForPrompt,
  SessionManager,
  type AgentSession,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionUIContext,
  type RegisteredCommand,
  type BuildSystemPromptOptions,
  type ToolInfo,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import { previewManagedSkills } from "./managed-tools/skill-prompt.js";
import { setup, textOf } from "./managed-tools/test/native-session.js";
import registerContext, {
  availableContextTokens,
  buildContextBreakdown,
  renderContextMarkdown,
} from "./context.js";

const sourceInfo = {
  path: "<builtin:read>",
  source: "builtin",
  scope: "temporary" as const,
  origin: "top-level" as const,
};

describe("renderContextMarkdown", () => {
  it("renders the projected prompt and active tool definitions in registry order", () => {
    const tools: ToolInfo[] = [
      {
        name: "read",
        description: "Read a file.",
        exposure: "direct",
        parameters: { type: "object", properties: { path: { type: "string" } } },
        sourceInfo,
      },
      {
        name: "write",
        description: "Write a file.",
        exposure: "direct",
        parameters: { type: "object", properties: {} },
        sourceInfo,
      },
    ];

    expect(
      renderContextMarkdown({
        timestamp: "2026-03-18T12:00:00.000Z",
        model: "provider/model-id",
        systemPrompt: "Projected system prompt.",
        tools,
        activeTools: ["write"],
      }),
    ).toBe(`<meta>

- **timestamp**: 2026-03-18T12:00:00.000Z
- **model**: provider/model-id

</meta>

<system-prompt>

Projected system prompt.

</system-prompt>

<tools>

### write

Write a file.

\`\`\`json
{
  "type": "object",
  "properties": {}
}
\`\`\`

</tools>
`);
  });
});

describe("buildContextBreakdown", () => {
  it("separates context files and skills from a matching Pi system prompt", () => {
    const options: BuildSystemPromptOptions = {
      customPrompt: "You are a concise coding assistant.",
      appendSystemPrompt: "Prefer minimal changes.",
      cwd: "/tmp/project",
      selectedTools: ["read"],
      contextFiles: [{ path: "/tmp/project/AGENTS.md", content: "Run bun check." }],
      skills: [
        {
          name: "review",
          description: "Review code",
          filePath: "/tmp/review/SKILL.md",
          baseDir: "/tmp/review",
          sourceInfo,
          disableModelInvocation: false,
        },
        {
          name: "manual-only",
          description: "Only available through its command",
          filePath: "/tmp/manual-only/SKILL.md",
          baseDir: "/tmp/manual-only",
          sourceInfo,
          disableModelInvocation: true,
        },
      ],
    };
    const skillPrompt = formatSkillsForPrompt(options.skills ?? []);
    const skillTokens = Math.ceil(skillPrompt.length / 4);
    const systemPrompt = `${options.customPrompt}\n\n${options.appendSystemPrompt}\n\n<project_context>\n\nProject-specific instructions and guidelines:\n\n<project_instructions path="/tmp/project/AGENTS.md">\nRun bun check.\n</project_instructions>\n\n</project_context>\n${skillPrompt}\nCurrent working directory: /tmp/project`;

    const result = buildContextBreakdown({
      total: 246,
      window: 10_000,
      systemPrompt,
      options,
      tools: [],
      activeTools: [],
      messageTokens: 50,
    });

    expect(result.total).toBe(246);
    expect(result.parts).toEqual([
      { label: "System prompt", tokens: 47 },
      { label: "System tools", tokens: 0, details: [] },
      {
        label: "Context files",
        tokens: 23,
        details: [{ label: "/tmp/project/AGENTS.md", tokens: 23 }],
      },
      { label: "Skills", tokens: skillTokens, details: [{ label: "review", tokens: skillTokens }] },
      { label: "Messages", tokens: 50 },
    ]);
  });

  it("uses static context estimates before the first provider response", () => {
    const result = buildContextBreakdown({
      total: 0,
      window: 1_000,
      systemPrompt: "12345678",
      options: { cwd: "/tmp" },
      tools: [],
      activeTools: [],
      messageTokens: 3,
    });

    expect(result.total).toBe(5);
    expect(result.parts.find((part) => part.label === "Messages")?.tokens).toBe(3);
  });

  it("does not rescale category estimates to fit a provider total", () => {
    const result = buildContextBreakdown({
      total: 4,
      window: 1_000,
      systemPrompt: "12345678901234567890",
      options: { cwd: "/tmp" },
      tools: [],
      activeTools: [],
      messageTokens: 3,
    });

    expect(result.total).toBe(4);
    expect(result.parts.find((part) => part.label === "System prompt")?.tokens).toBe(5);
    expect(result.parts.find((part) => part.label === "Messages")?.tokens).toBe(3);
    expect(result.parts.reduce((sum, part) => sum + part.tokens, 0)).toBe(8);
    expect(availableContextTokens(result)).toBe(996);
  });
});

it("inspector estimates projected messages without changing raw history", async () => {
  const manager = SessionManager.inMemory("/tmp");
  manager.appendMessage({
    role: "system",
    content: "12345678",
    toolsAdded: [
      { name: "read", description: "Read a file.", parameters: { type: "object", properties: {} } },
    ],
    timestamp: 0,
  });
  const omitted = manager.appendMessage({
    role: "user",
    content: "omitted ".repeat(100),
    timestamp: 1,
  });
  const replaced = manager.appendMessage({
    role: "user",
    content: "replaced ".repeat(100),
    timestamp: 2,
  });
  manager.appendContextEdit(omitted, null);
  manager.appendContextEdit(replaced, { content: "12345678" });
  let handler!: RegisteredCommand["handler"];
  registerContext({
    registerCommand(_name: string, command: Omit<RegisteredCommand, "name" | "sourceInfo">) {
      handler = command.handler;
    },
    getAllTools: () => [
      {
        name: "read",
        description: "Read a file.",
        exposure: "direct",
        parameters: { type: "object", properties: {} },
        sourceInfo,
      },
    ],
    getActiveTools: () => ["read"],
  } as unknown as ExtensionAPI);
  let lines: string[] = [];
  const theme = { fg: (_color: string, text: string) => text, bold: (text: string) => text };
  await handler("", {
    mode: "tui",
    model: { id: "test", contextWindow: 10000 },
    sessionManager: manager,
    getSystemPrompt: () => "12345678",
    getSystemPromptOptions: () => ({ cwd: "/tmp" }),
    getContextUsage: () => undefined,
    ui: {
      custom: async (
        factory: (
          _tui: unknown,
          theme: unknown,
          _kb: unknown,
          done: () => void,
        ) => { render(width: number): string[] },
      ) => {
        lines = factory(undefined, theme, undefined, () => {}).render(120);
      },
    },
  } as unknown as ExtensionCommandContext);
  expect(lines.join("\n")).toContain("Messages: ~2 tokens");
  expect(lines.join("\n")).toContain("System tools: ~24 tokens");
  expect(lines.join("\n")).toContain("28/10k tokens");
  expect(manager.getEntry(omitted)).toMatchObject({ message: { content: "omitted ".repeat(100) } });
  expect(manager.getEntry(replaced)).toMatchObject({
    message: { content: "replaced ".repeat(100) },
  });
});

function inspectContext(session: AgentSession) {
  let lines: string[] = [];
  const theme = { fg: (_color: string, text: string) => text, bold: (text: string) => text };
  session.extensionRunner.setUIContext(
    {
      custom: async (
        factory: (
          _tui: unknown,
          theme: unknown,
          _kb: unknown,
          done: () => void,
        ) => { render(width: number): string[] },
      ) => {
        lines = factory(undefined, theme, undefined, () => {}).render(120);
      },
    } as unknown as ExtensionUIContext,
    "tui",
  );
  return async (command = "/context all") => {
    await session.prompt(command);
    return lines;
  };
}

it("shows native Code Mode tools only under codemode before the first prompt", async () => {
  const h = await setup(undefined, {
    defaultTools: ["edit", "write", "codemode", "exec_command", "write_stdin", "collaboration"],
    extensionFactories: [registerContext],
    extensionTools: [
      {
        name: "collaboration",
        label: "Collaboration",
        description: "Collaborate with agents.",
        exposure: "model-only",
        parameters: Type.Object({}),
        async execute() {
          throw new Error("Unexpected tool call");
        },
      },
    ],
  });
  const inspect = inspectContext(h.session);
  h.session.agent.streamFunction = () => {
    throw new Error("Context inspection should not make a provider request");
  };

  expect(await inspect("/context")).toContainEqual(
    expect.stringMatching(/System tools: .*excludes generated Code Mode descriptions/),
  );

  const lines = await inspect();
  expect(lines.join("\n")).toContain("System tools · 2 items");
  expect(lines.filter((line) => /^[├└] /.test(line))).toEqual([
    expect.stringMatching(/^[├└] collaboration:/),
    expect.stringMatching(/^[├└] codemode:/),
  ]);
  for (const name of ["edit", "write", "exec_command", "write_stdin"])
    expect(lines).toContainEqual(expect.stringMatching(new RegExp(`^[│ ] [├└] ${name}\\b`)));
  expect(lines.join("\n")).not.toMatch(/[├└] (?:bash|read|web_run|view_image)\b/);

  h.setTools(["read", "codemode"]);
  const shellFree = await inspect();
  expect(shellFree.join("\n")).toContain("System tools · 1 items");
  expect(shellFree).toContainEqual(expect.stringMatching(/^[│ ] [├└] read\b/));
  expect(shellFree.join("\n")).not.toMatch(/[├└] (?:exec_command|write_stdin|collaboration)\b/);
});

it("advertises real skills with managed shell or read, but not without a reader", async () => {
  const h = await setup(undefined, {
    defaultTools: ["-read", "-bash", "+codemode", "+exec_command", "+write_stdin"],
    extensionFactories: [
      (pi) =>
        registerContext(pi, (prompt, ctx) =>
          previewManagedSkills(prompt, ctx.getSystemPromptOptions()),
        ),
    ],
    skills: {
      "fixture-skill":
        "---\nname: fixture-skill\ndescription: A test skill.\n---\n\nSkill fixture body.",
      "manual-skill":
        "---\nname: manual-skill\ndescription: A manual skill.\ndisable-model-invocation: true\n---\n\nManual fixture body.",
    },
  });
  const inspect = inspectContext(h.session);
  expect((await inspect()).join("\n")).toMatch(/Skills · 1 items\b[^\n]*\n└ fixture-skill:/);

  const path = ".pi/skills/fixture-skill/SKILL.md";
  const managed = await h.run(
    `text((await tools.exec_command({cmd:${JSON.stringify(`cat ${path}`)},login:false})).output)`,
  );
  expect(textOf(managed)).toContain("Skill fixture body.");
  expect(h.declarations[0]).toEqual(["codemode"]);
  expect(h.systemPrompts[0]).toContain("<name>fixture-skill</name>");
  expect(h.systemPrompts[0]).not.toMatch(/manual-skill|Skill fixture body\./);
  expect(h.session.messages).toContainEqual(
    expect.objectContaining({
      role: "system",
      sections: expect.objectContaining({
        skills: expect.stringContaining("<name>fixture-skill</name>"),
      }),
    }),
  );

  h.setTools(["codemode", "read"]);
  const readOnly = await h.run(`text(await tools.read({path:${JSON.stringify(path)}}))`);
  expect(textOf(readOnly)).toContain("Skill fixture body.");
  expect(h.systemPrompts.at(-1)?.match(/<available_skills>/g)).toHaveLength(1);
  expect(h.systemPrompts.at(-1)).toContain("<name>fixture-skill</name>");

  h.setTools(["codemode"]);
  expect((await inspect()).join("\n")).toContain("Skills · 0 items");
  await h.run("text(42)");
  expect(h.systemPrompts.at(-1)).not.toContain("<available_skills>");
});

it("exports nested tools beneath Code Mode without declaring them directly", () => {
  const makeTool = (name: string, exposure: ToolInfo["exposure"]): ToolInfo => ({
    name,
    description: "",
    parameters: { type: "object", properties: {} },
    exposure,
    sourceInfo,
  });
  const report = renderContextMarkdown({
    timestamp: "2026-03-18T12:00:00.000Z",
    model: "provider/model-id",
    systemPrompt: "",
    tools: [
      makeTool("codemode", "model-only"),
      makeTool("read", "direct"),
      makeTool("lookup", "deferred"),
      makeTool("collaboration", "model-only"),
      makeTool("hidden", "hidden"),
    ],
    activeTools: ["codemode", "read", "collaboration"],
    hiddenTools: ["read"],
  });
  expect(report.match(/^### .+$/gm)).toEqual(["### codemode", "### collaboration"]);
  expect(report.match(/^- `.+`$/gm)).toEqual(["- `read`", "- `lookup`"]);
});
