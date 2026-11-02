import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Value } from "typebox/value";
import type { BashGateRule, BitesConfig } from "./config.js";

let agentDir = "";

vi.mock("@earendil-works/pi-coding-agent", () => ({
  CONFIG_DIR_NAME: ".pi",
  getAgentDir: () => agentDir,
}));

afterEach(() => {
  if (agentDir) rmSync(agentDir, { recursive: true, force: true });
  agentDir = "";
});

describe("config JSON schema", () => {
  const schema = JSON.parse(
    readFileSync(new URL("../../pi-bites.schema.json", import.meta.url), "utf8"),
  );
  const rule = {
    cmd: ["bun"],
    subcommands: "test",
    flagAny: ["--force"],
    redirects: "any-write",
    reason: "Ask before running",
  } satisfies Required<BashGateRule>;
  const config = {
    smallModel: { model: "provider/model", thinking: "low" },
    statusline: { command: "echo status" },
    bashGate: { mode: "auto", rules: [rule] },
    notifications: { command: "" },
    autoCompaction: { thresholdTokens: 200_000 },
    autoMode: { model: "provider/model", thinking: "max", policy: "Review safely" },
    codexAdapter: { webSearchProviders: ["trusted-proxy"], allowOpenAICodexFallback: false },
    subagents: {
      defaultModel: "provider/model",
      defaultReasoningEffort: "off",
      maxDepth: 0,
      maxConcurrent: 3,
      fleetView: true,
    },
    disable: ["notifications"],
  } satisfies {
    [K in Exclude<keyof BitesConfig, "$schema">]-?: Required<NonNullable<BitesConfig[K]>>;
  };

  test.each([
    {},
    config,
    { $schema: "file:///tmp/pi-bites.schema.json", ...config },
    { bashGate: { rules: [{}, { cmd: "bun", subcommands: [], flagAny: "--force" }] } },
    { codexAdapter: { webSearchProviders: [] } },
    { subagents: { maxDepth: 1024, maxConcurrent: 1024, fleetView: false } },
    ...["off", "minimal", "low", "medium", "high", "xhigh", "max"].map(
      (defaultReasoningEffort) => ({ subagents: { defaultReasoningEffort } }),
    ),
  ])("accepts valid config %j in both schema and loader", async (value) => {
    const { parseBitesConfig } = await import("./config.js");
    expect(Value.Check(schema, value)).toBe(true);
    expect(parseBitesConfig(value)).toEqual(value);
  });

  test.each([
    [],
    null,
    { smallModel: { model: 42 } },
    { smallModel: { thinking: "invalid" } },
    { statusline: { command: false } },
    { notifications: { command: null } },
    { autoCompaction: { thresholdTokens: 0 } },
    { autoCompaction: { thresholdTokens: 1.5 } },
    { autoMode: { policy: [] } },
    { bashGate: { mode: "automatic" } },
    { bashGate: { rules: [{ cmd: [42] }] } },
    { bashGate: { rules: [{ subcommands: false }] } },
    { bashGate: { rules: [{ flagAny: 42 }] } },
    { bashGate: { rules: [{ redirects: "write" }] } },
    { bashGate: { rules: [{ reason: false }] } },
    { codexAdapter: { webSearchProviders: [""] } },
    { codexAdapter: { webSearchProviders: [" \t\n"] } },
    { codexAdapter: { allowOpenAICodexFallback: "yes" } },
    { subagents: [] },
    { subagents: { defaultModel: 1 } },
    { subagents: { defaultReasoningEffort: "turbo" } },
    { subagents: { maxDepth: -1 } },
    { subagents: { maxDepth: 1025 } },
    { subagents: { maxDepth: 1.5 } },
    { subagents: { maxConcurrent: 0 } },
    { subagents: { maxConcurrent: 1025 } },
    { subagents: { maxConcurrent: "3" } },
    { subagents: { maxConcurrent: 1.5 } },
    { subagents: { fleetView: "on" } },
    { disable: ["unknown"] },
  ])("rejects invalid values %j in both schema and loader", async (value) => {
    const { parseBitesConfig } = await import("./config.js");
    expect(Value.Check(schema, value)).toBe(false);
    expect(parseBitesConfig(value)).toBeUndefined();
  });

  test.each([
    { smallModle: {} },
    ...Object.keys(config)
      .filter((key) => key !== "disable")
      .map((key) => ({ [key]: { staleSetting: true } })),
    { codexAdapter: { providers: ["openai"] } },
    { subagents: { scopeModels: false } },
    { subagents: { defaultJoinMode: "smart" } },
    { bashGate: { rules: [{ flagsAny: "--force" }] } },
    { disable: ["explore"] },
    { disable: ["inlineReferences"] },
    { disable: ["slashSkillAutocomplete"] },
  ])("flags stale/unknown settings %j without changing runtime compatibility", async (value) => {
    const { parseBitesConfig } = await import("./config.js");
    expect(Value.Check(schema, value)).toBe(false);
    expect(parseBitesConfig(value)).toBeDefined();
  });
});

describe("loadConfig", () => {
  test("merges subagent fields independently and forgets removed settings on the next load", async () => {
    const project = mkdtempSync(join(tmpdir(), "pi-bites-project-"));
    agentDir = mkdtempSync(join(tmpdir(), "pi-bites-agent-"));
    const globalPath = join(agentDir, "pi-bites.json");
    const projectPath = join(project, ".pi", "pi-bites.json");
    mkdirSync(join(project, ".pi"));
    writeFileSync(
      globalPath,
      JSON.stringify({
        subagents: {
          defaultModel: "provider/global",
          defaultReasoningEffort: "high",
          maxConcurrent: 8,
          maxDepth: 2,
        },
      }),
    );
    writeFileSync(
      projectPath,
      JSON.stringify({
        subagents: {
          defaultModel: "provider/project",
          maxConcurrent: 1,
          fleetView: false,
        },
      }),
    );
    try {
      const { loadConfig } = await import("./config.js");
      expect(loadConfig(project).subagents).toEqual({
        defaultModel: "provider/project",
        defaultReasoningEffort: "high",
        maxConcurrent: 1,
        maxDepth: 2,
        fleetView: false,
      });
      rmSync(projectPath);
      expect(loadConfig(project).subagents).toEqual({
        defaultModel: "provider/global",
        defaultReasoningEffort: "high",
        maxConcurrent: 8,
        maxDepth: 2,
      });
      rmSync(globalPath);
      expect(loadConfig(project).subagents).toEqual({});
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });

  test("ignores the retired explore toggle without disabling subagents or losing config", async () => {
    const { EXTENSION_NAMES, parseBitesConfig } = await import("./config.js");
    expect(EXTENSION_NAMES).not.toContain("explore");
    expect(EXTENSION_NAMES).toContain("subagents");
    expect(
      parseBitesConfig({
        autoCompaction: { thresholdTokens: 120_000 },
        disable: ["explore", "notifications"],
      }),
    ).toEqual({
      autoCompaction: { thresholdTokens: 120_000 },
      disable: ["notifications"],
    });
    expect(parseBitesConfig({ disable: ["explore", "subagents"] })?.disable).toEqual(["subagents"]);
    expect(parseBitesConfig({ disable: ["explore", "unknown"] })).toBeUndefined();
  });

  test("merges config from native pi-bites files", async () => {
    const project = mkdtempSync(join(tmpdir(), "pi-bites-project-"));
    agentDir = mkdtempSync(join(tmpdir(), "pi-bites-agent-"));

    writeFileSync(
      join(agentDir, "pi-bites.json"),
      JSON.stringify({
        autoCompaction: { thresholdTokens: 150_000 },
        smallModel: { model: "github-copilot/claude-haiku-4.5", thinking: "low" },
        codexAdapter: { webSearchProviders: ["github-copilot"] },
      }),
    );
    mkdirSync(join(project, ".pi"));
    writeFileSync(
      join(project, ".pi", "pi-bites.json"),
      JSON.stringify({
        autoCompaction: { thresholdTokens: 120_000 },
        smallModel: { thinking: "minimal" },
        codexAdapter: { webSearchProviders: ["aws-bedrock"] },
      }),
      { flag: "wx" },
    );

    const { loadConfig, parseBitesConfig } = await import("./config.js");
    expect(
      parseBitesConfig({
        autoMode: { thinking: "low" },
        bashGate: { mode: "auto" },
        codexAdapter: {
          webSearchProviders: ["trusted-responses-proxy"],
          allowOpenAICodexFallback: true,
        },
        disable: ["notifications", "autoMode", "codexAdapter"],
      }),
    ).toBeDefined();
    expect(parseBitesConfig({ disable: ["not-an-extension"] })).toBeUndefined();
    expect(parseBitesConfig({ autoCompaction: { thresholdTokens: 0 } })).toBeUndefined();
    expect(parseBitesConfig({ bashGate: { mode: "automatic" } })).toBeUndefined();
    expect(
      parseBitesConfig({ codexAdapter: { webSearchProviders: ["trusted-responses-proxy"] } }),
    ).toBeDefined();
    expect(parseBitesConfig({ codexAdapter: { webSearchProviders: [""] } })).toBeUndefined();
    expect(parseBitesConfig({ codexAdapter: { allowOpenAICodexFallback: "yes" } })).toBeUndefined();

    const config = loadConfig(project);
    expect(config.autoCompaction?.thresholdTokens).toBe(120_000);
    expect(config.smallModel).toEqual({
      model: "github-copilot/claude-haiku-4.5",
      thinking: "minimal",
    });
    expect(config.codexAdapter).toEqual({ webSearchProviders: ["aws-bedrock"] });

    rmSync(project, { recursive: true, force: true });
  });

  test("reports malformed config and falls back safely", async () => {
    const project = mkdtempSync(join(tmpdir(), "pi-bites-project-"));
    agentDir = mkdtempSync(join(tmpdir(), "pi-bites-agent-"));
    mkdirSync(join(project, ".pi"));
    writeFileSync(join(project, ".pi", "pi-bites.json"), JSON.stringify({ disable: [42] }));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const { loadConfig } = await import("./config.js");
      expect(loadConfig(project)).toEqual({
        smallModel: {},
        statusline: {},
        bashGate: {},
        notifications: {},
        autoCompaction: {},
        autoMode: {},
        codexAdapter: {},
        subagents: {},
      });
      expect(error).toHaveBeenCalledWith(expect.stringContaining("failed to parse project-local"));
    } finally {
      error.mockRestore();
      rmSync(project, { recursive: true, force: true });
    }
  });
});

describe("config editing", () => {
  let project: string;
  let globalPath: string;
  let projectPath: string;

  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), "pi-bites-project-"));
    agentDir = mkdtempSync(join(tmpdir(), "pi-bites-agent-"));
    globalPath = join(agentDir, "pi-bites.json");
    projectPath = join(project, ".pi", "pi-bites.json");
    mkdirSync(join(project, ".pi"));
  });

  afterEach(() => rmSync(project, { recursive: true, force: true }));

  test.each(["global", "project"] as const)(
    "refuses invalid %s config without writing either file",
    async (scope) => {
      const { setConfigValue } = await import("./config.js");
      for (const bytes of ["{ invalid JSON", "[]", '{"smallModel":{"thinking":"invalid"}}']) {
        const invalidPath = scope === "global" ? globalPath : projectPath;
        const otherPath = scope === "global" ? projectPath : globalPath;
        writeFileSync(invalidPath, bytes);
        writeFileSync(otherPath, '{"custom":true}');
        expect(() => setConfigValue(project, "project", "smallModel", "thinking", "high")).toThrow(
          invalidPath,
        );
        expect(readFileSync(invalidPath, "utf8")).toBe(bytes);
        expect(readFileSync(otherPath, "utf8")).toBe('{"custom":true}');
      }
    },
  );

  test("edits one scope, preserves unknown settings, and resets to inherited values", async () => {
    const { loadConfig, setConfigValue } = await import("./config.js");
    const global = { subagents: { defaultModel: "provider/global", maxConcurrent: 8 } };
    writeFileSync(globalPath, JSON.stringify(global));
    writeFileSync(projectPath, JSON.stringify({ custom: true, subagents: { custom: 42 } }));
    expect(
      setConfigValue(project, "project", "subagents", "defaultModel", "provider/project"),
    ).toBe(true);
    expect(loadConfig(project).subagents?.defaultModel).toBe("provider/project");
    expect(setConfigValue(project, "project", "subagents", "defaultModel", undefined)).toBe(true);
    expect(loadConfig(project).subagents?.defaultModel).toBe("provider/global");
    expect(JSON.parse(readFileSync(projectPath, "utf8"))).toEqual({
      custom: true,
      subagents: { custom: 42 },
    });
    expect(JSON.parse(readFileSync(globalPath, "utf8"))).toEqual(global);
    // Read the current file for each edit, not a stale UI snapshot.
    writeFileSync(projectPath, '{"external":true}');
    setConfigValue(project, "project", "subagents", "fleetView", false);
    expect(JSON.parse(readFileSync(projectPath, "utf8"))).toEqual({
      external: true,
      subagents: { fleetView: false },
    });
  });

  test("validates values before writing and does not create files for a no-op", async () => {
    const { setConfigValue } = await import("./config.js");
    expect(setConfigValue(project, "project", "subagents", "maxDepth", undefined)).toBe(false);
    expect(existsSync(projectPath)).toBe(false);
    expect(() => setConfigValue(project, "project", "subagents", "maxConcurrent", 0)).toThrow();
    expect(() => setConfigValue(project, "project", "subagents", "__proto__", {})).toThrow();
    expect(existsSync(projectPath)).toBe(false);
    setConfigValue(project, "project", "notifications", "command", "");
    expect(JSON.parse(readFileSync(projectPath, "utf8"))).toEqual({
      notifications: { command: "" },
    });
  });

  test("toggles only the selected scope and preserves union semantics and legacy aliases", async () => {
    const { loadConfig, setConfigValue } = await import("./config.js");
    writeFileSync(globalPath, '{"disable":["inlineReferences","notifications"]}');
    writeFileSync(projectPath, '{"disable":["slashSkillAutocomplete"]}');
    setConfigValue(project, "project", "disable", "skillPromptReferences", false);
    expect(loadConfig(project).disable).toEqual(["skillPromptReferences", "notifications"]);
    setConfigValue(project, "global", "disable", "skillPromptReferences", false);
    expect(loadConfig(project).disable).toEqual(["notifications"]);
    setConfigValue(project, "project", "disable", "codexAdapter", true);
    expect(loadConfig(project).disable).toEqual(["notifications", "codexAdapter"]);
    setConfigValue(project, "project", "disable", "codexAdapter", false);
    expect(JSON.parse(readFileSync(projectPath, "utf8"))).toEqual({});
  });

  test("reports unreadable config and write failures", async () => {
    const { setConfigValue } = await import("./config.js");
    mkdirSync(projectPath);
    expect(() => setConfigValue(project, "global", "disable", "view", true)).toThrow(projectPath);
    expect(existsSync(globalPath)).toBe(false);
    rmSync(projectPath, { recursive: true });
    // An agent directory that is a file makes creating the global config fail.
    rmSync(agentDir, { recursive: true });
    writeFileSync(agentDir, "not a directory");
    expect(() => setConfigValue(project, "global", "disable", "view", true)).toThrow();
  });
});
