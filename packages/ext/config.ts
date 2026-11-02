/**
 * Pi-bites configuration loader.
 *
 * Config is read from two optional JSON files, merged with project-local taking precedence:
 *   ~/.pi/agent/pi-bites.json   (global)
 *   <cwd>/.pi/pi-bites.json     (project-local)
 *
 * Example pi-bites.json:
 * ```json
 * {
 *   "$schema": "https://raw.githubusercontent.com/jamestrew/pi-bites/master/pi-bites.schema.json",
 *   "smallModel": {
 *     "model": "github-copilot/claude-haiku-4.5",
 *     "thinking": "low"
 *   },
 *   "statusline": {
 *     "command": "python get_usage_limits.py"
 *   },
 *   "autoCompaction": {
 *     "thresholdTokens": 200000
 *   },
 *   "bashGate": {
 *     "mode": "yolo",
 *     "rules": [
 *       { "cmd": "bun", "subcommands": ["test"] },
 *       { "cmd": "npm", "subcommands": ["test"] },
 *       { "cmd": "pytest" }
 *     ]
 *   }
 * }
 * ```
 *
 * Each top-level section is optional — omitted sections fall back to built-in defaults.
 * For bashGate.rules, providing an array adds extra gated rules on top of the
 * built-in destructive-command protections.
 *
 * Use `disable` to turn off individual extensions by name. Valid names:
 *   "bashGate" | "autoMode" | "footer" | "statusline" | "tokenCount" | "usageDashboard" | "context" | "tools" | "fzf" | "notifications" | "autoCompaction" | "spotme" | "skillPromptReferences" | "promptNormalization" | "atMentionContext" | "sessionTracker" | "ponytail" | "subagents" | "view" | "codexAdapter"
 *
 * Global and project-local `disable` arrays are **unioned** — disabling something globally
 * suppresses it in every project.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import type { ThinkingLevel } from "@earendil-works/pi-ai";
import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";

import { DEFAULT_SMALL_MODEL, DEFAULT_SMALL_MODEL_THINKING } from "./small-model.js";

export type OneOrMany<T> = T | T[];
export const BASH_GATE_MODES = ["auto", "strict", "yolo"] as const;
export type BashGateMode = (typeof BASH_GATE_MODES)[number];
export const BASH_GATE_REDIRECT_RULES = ["any-write", "append", "truncate"] as const;
export type BashGateRedirectRule = (typeof BASH_GATE_REDIRECT_RULES)[number];

export const EXTENSION_NAMES = [
  "bashGate",
  "footer",
  "statusline",
  "tokenCount",
  "usageDashboard",
  "context",
  "tools",
  "fzf",
  "notifications",
  "autoCompaction",
  "autoMode",
  "spotme",
  "skillPromptReferences",
  "promptNormalization",
  "atMentionContext",
  "sessionTracker",
  "ponytail",
  "subagents",
  "view",
  "codexAdapter",
] as const;

export type ExtensionName = (typeof EXTENSION_NAMES)[number];

const THINKING_LEVELS = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const satisfies readonly ThinkingLevel[];
const StringOrListSchema = Type.Union([Type.String(), Type.Array(Type.String())]);

const SmallModelSchema = Type.Object({
  model: Type.Optional(
    Type.String({
      description: "Cheap model for lightweight internal tasks, as provider/model-id.",
      default: DEFAULT_SMALL_MODEL,
    }),
  ),
  thinking: Type.Optional(
    Type.Enum(THINKING_LEVELS, {
      description: "Thinking level for lightweight internal tasks.",
      default: DEFAULT_SMALL_MODEL_THINKING,
    }),
  ),
});
export type SmallModelConfig = Static<typeof SmallModelSchema>;

const StatuslineSchema = Type.Object({
  command: Type.Optional(
    Type.String({
      description: "Shell command whose trimmed stdout is shown in the statusline.",
    }),
  ),
});
export type StatuslineConfig = Static<typeof StatuslineSchema>;

const BashGateRuleSchema = Type.Object({
  cmd: Type.Optional(StringOrListSchema),
  subcommands: Type.Optional(StringOrListSchema),
  flagAny: Type.Optional(StringOrListSchema),
  redirects: Type.Optional(Type.Enum(BASH_GATE_REDIRECT_RULES)),
  reason: Type.Optional(Type.String()),
});
export type BashGateRule = Static<typeof BashGateRuleSchema>;

const BashGateSchema = Type.Object({
  mode: Type.Optional(
    Type.Enum(BASH_GATE_MODES, {
      description: "Initial permission mode for each session.",
      default: "auto",
    }),
  ),
  rules: Type.Optional(
    Type.Array(BashGateRuleSchema, {
      description: "Extra gated rules added to the built-in destructive-command protections.",
    }),
  ),
});
export type BashGateConfig = Static<typeof BashGateSchema>;

const NotificationsSchema = Type.Object({
  command: Type.Optional(
    Type.String({
      description:
        "Shell command for notifications; receives { cwd, message } JSON on stdin. An empty string disables notifications.",
    }),
  ),
});
export type NotificationsConfig = Static<typeof NotificationsSchema>;

const AutoCompactionSchema = Type.Object({
  thresholdTokens: Type.Optional(
    Type.Integer({
      minimum: 1,
      default: 200000,
      description: "Token cap; compacts sooner at 85% of the active model's context window.",
    }),
  ),
});
export type AutoCompactionConfig = Static<typeof AutoCompactionSchema>;

const AutoModeSchema = Type.Object({
  model: Type.Optional(
    Type.String({
      description: "Reviewer model as provider/model-id. Defaults to the active model.",
    }),
  ),
  thinking: Type.Optional(
    Type.Enum(THINKING_LEVELS, {
      description: "Reviewer thinking level.",
      default: "low",
    }),
  ),
  policy: Type.Optional(
    Type.String({
      description: "Reviewer policy text. Defaults to the bundled safety policy.",
    }),
  ),
});
export type AutoModeConfig = Static<typeof AutoModeSchema>;

const CodexAdapterSchema = Type.Object({
  webSearchProviders: Type.Optional(
    Type.Array(Type.String({ pattern: "\\S" }), {
      description: "Responses provider IDs explicitly trusted to implement Codex /alpha/search.",
    }),
  ),
  allowOpenAICodexFallback: Type.Optional(
    Type.Boolean({
      default: false,
      description:
        "Permit web_run to use stock openai-codex auth when the active provider cannot search.",
    }),
  ),
});
export type CodexAdapterConfig = Static<typeof CodexAdapterSchema>;

const SubagentsSchema = Type.Object({
  defaultModel: Type.Optional(
    Type.String({
      description:
        "Default child model as provider/model-id. Omitted: inherit the parent model. Always subject to the root session's model scope.",
    }),
  ),
  defaultReasoningEffort: Type.Optional(
    Type.Enum(["off", ...THINKING_LEVELS], {
      description:
        "Default child reasoning effort; explicit requests and role policy still apply. Omitted: inherit parent effort, or use Pi defaults when selecting a model.",
    }),
  ),
  maxDepth: Type.Optional(
    Type.Integer({
      minimum: 0,
      maximum: 1024,
      description: "Optional nesting cap (root depth zero). Omitted: uncapped nesting.",
    }),
  ),
  maxConcurrent: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 1024,
      default: 3,
      description: "Shared execution and runtime residency budget across the root's descendants.",
    }),
  ),
  fleetView: Type.Optional(
    Type.Boolean({
      default: true,
      description: "Show the compact, read-only Fleet above the editor.",
    }),
  ),
});
export type SubagentsConfig = Static<typeof SubagentsSchema>;

// Runtime accepts unknown keys to preserve existing configs during reads and writes.
// The generator closes all objects in the editor schema to flag stale settings.
export const BitesConfigSchema = Type.Object(
  {
    $schema: Type.Optional(
      Type.String({
        description: "Editor JSON Schema location. Does not affect runtime settings.",
      }),
    ),
    smallModel: Type.Optional(SmallModelSchema),
    statusline: Type.Optional(StatuslineSchema),
    bashGate: Type.Optional(BashGateSchema),
    notifications: Type.Optional(NotificationsSchema),
    autoCompaction: Type.Optional(AutoCompactionSchema),
    autoMode: Type.Optional(AutoModeSchema),
    codexAdapter: Type.Optional(CodexAdapterSchema),
    subagents: Type.Optional(SubagentsSchema),
    disable: Type.Optional(
      Type.Array(Type.Enum(EXTENSION_NAMES), {
        description:
          "Extensions disabled globally or for this project. Global and project lists are unioned. Use current names; retired aliases are flagged by this schema.",
      }),
    ),
  },
  {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "Pi-bites configuration",
    description:
      "Global ~/.pi/agent/pi-bites.json or project-local .pi/pi-bites.json. Project values override global values within each section; disable lists are unioned. All settings are optional.",
    $comment:
      "Generated from packages/ext/config.ts by bun run schema:generate. Do not edit directly.",
  },
);
export type BitesConfig = Static<typeof BitesConfigSchema>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseBitesConfig(value: unknown): BitesConfig | undefined {
  // Drop the retired explore toggle; preserve renamed disables without duplicate names.
  if (isRecord(value) && Array.isArray(value.disable)) {
    value = {
      ...value,
      disable: [
        ...new Set(
          value.disable
            .filter((name: unknown) => name !== "explore")
            .map((name: unknown) =>
              name === "inlineReferences" || name === "slashSkillAutocomplete"
                ? "skillPromptReferences"
                : name,
            ),
        ),
      ],
    };
  }
  return Value.Check(BitesConfigSchema, value) ? value : undefined;
}

function readConfigFile(filePath: string): BitesConfig {
  try {
    const config = parseBitesConfig(JSON.parse(readFileSync(filePath, "utf-8")));
    if (!config) throw new Error("config does not match the pi-bites schema");
    return config;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to read config at ${filePath}: ${message}`);
  }
}

function tryReadJson(filePath: string, label: string): BitesConfig {
  try {
    return readConfigFile(filePath);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`pi-bites: failed to parse ${label} config at ${filePath}: ${message}`);
    return {};
  }
}

/**
 * Load and merge config from global and project-local files.
 * Project-local values override global values within each section.
 */
export function loadConfig(cwd: string): BitesConfig {
  const globalPath = join(getAgentDir(), "pi-bites.json");
  const projectPath = join(cwd, CONFIG_DIR_NAME, "pi-bites.json");

  const global = tryReadJson(globalPath, "global");
  const project = tryReadJson(projectPath, "project-local");

  const disableUnion: ExtensionName[] = [
    ...new Set([...(global.disable ?? []), ...(project.disable ?? [])]),
  ];

  return {
    smallModel: { ...global.smallModel, ...project.smallModel },
    statusline: { ...global.statusline, ...project.statusline },
    bashGate: { ...global.bashGate, ...project.bashGate },
    notifications: { ...global.notifications, ...project.notifications },
    autoCompaction: { ...global.autoCompaction, ...project.autoCompaction },
    autoMode: { ...global.autoMode, ...project.autoMode },
    codexAdapter: { ...global.codexAdapter, ...project.codexAdapter },
    subagents: { ...global.subagents, ...project.subagents },
    ...(disableUnion.length > 0 ? { disable: disableUnion } : {}),
  };
}

// ---------------------------------------------------------------------------
// Scope-aware config mutation
// ---------------------------------------------------------------------------

function writeConfigFile(filePath: string, config: BitesConfig): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, JSON.stringify(config, null, 2) + "\n", "utf-8");
}

export type ConfigScope = "global" | "project";

function configPaths(cwd: string): Record<ConfigScope, string> {
  return {
    global: join(getAgentDir(), "pi-bites.json"),
    project: join(cwd, CONFIG_DIR_NAME, "pi-bites.json"),
  };
}

/** Unlike the startup loader, editing must never silently discard invalid files. */
export function readConfigScopes(cwd: string): Record<ConfigScope, BitesConfig> {
  const paths = configPaths(cwd);
  return { global: readConfigFile(paths.global), project: readConfigFile(paths.project) };
}

/** Update one field in one scope; undefined removes an override. Preserve unrelated keys. */
export function setConfigValue(
  cwd: string,
  scope: ConfigScope,
  section: string,
  key: string,
  value: unknown,
): boolean {
  const config = readConfigScopes(cwd)[scope];
  const before = JSON.stringify(config);
  if (section === "disable") {
    if (!EXTENSION_NAMES.some((name) => name === key) || typeof value !== "boolean")
      throw new Error("Invalid extension toggle");
    const names = new Set(config.disable ?? []);
    if (value) names.add(key as ExtensionName);
    else names.delete(key as ExtensionName);
    if (names.size) config.disable = [...names];
    else delete config.disable;
  } else {
    const schema = BitesConfigSchema.properties;
    if (!Object.hasOwn(schema, section)) throw new Error("Unknown config section");
    const sectionSchema = schema[section as keyof typeof schema];
    if (!("properties" in sectionSchema) || !Object.hasOwn(sectionSchema.properties, key))
      throw new Error("Unknown config field");
    const record = config as Record<string, unknown>;
    const fields = { ...(isRecord(record[section]) ? record[section] : {}) };
    if (value === undefined) delete fields[key];
    else fields[key] = value;
    if (Object.keys(fields).length) record[section] = fields;
    else delete record[section];
  }
  if (!parseBitesConfig(config)) throw new Error("Value does not match the pi-bites schema");
  if (before === JSON.stringify(config)) return false;
  writeConfigFile(configPaths(cwd)[scope], config);
  return true;
}
