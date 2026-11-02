import {
  getSettingsListTheme,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Container, SettingsList, Text, type SettingItem } from "@earendil-works/pi-tui";
import {
  BitesConfigSchema,
  EXTENSION_NAMES,
  readConfigScopes,
  setConfigValue,
  type BitesConfig,
  type ConfigScope,
} from "./config.js";

type UI = ExtensionContext["ui"];
type Row = Omit<SettingItem, "values" | "submenu">;
type Field = {
  section: string;
  key: string;
  type?: string;
  enum?: string[];
  description?: string;
  default?: unknown;
};

const fields: Field[] = Object.entries(BitesConfigSchema.properties).flatMap(([section, schema]) =>
  "properties" in schema
    ? Object.entries(schema.properties as Record<string, Omit<Field, "section" | "key">>).map(
        ([key, field]) => ({ section, key, ...field }),
      )
    : [],
);
const RESET = "Reset to inherited / built-in value";

function valueAt(config: BitesConfig, field: Field): unknown {
  const section = config[field.section as keyof BitesConfig];
  return section && typeof section === "object" ? Reflect.get(section, field.key) : undefined;
}

function display(value: unknown): string {
  if (value === undefined) return "built-in";
  return typeof value === "string" && value !== ""
    ? value.replace(/\s+/g, " ")
    : JSON.stringify(value);
}

function selectSetting(ui: UI, title: string, rows: Row[], selected?: string) {
  return ui.custom<string | undefined>((_tui, theme, _kb, done) => {
    const container = new Container();
    container.addChild(new Text(theme.fg("accent", title), 1, 1));
    const list = new SettingsList(
      rows.map((row) => ({
        ...row,
        submenu: () => {
          done(row.id);
          return new Text("");
        },
      })),
      14,
      getSettingsListTheme(),
      () => {},
      () => done(undefined),
      { enableSearch: true },
    );
    if (selected) list.selectItem(selected);
    container.addChild(list);
    container.addChild(
      new Text(theme.fg("dim", "Type to filter · Enter to edit · Esc to close"), 1, 1),
    );
    return {
      render: (width) => container.render(width),
      invalidate: () => container.invalidate(),
      handleInput: (data) => list.handleInput(data),
    };
  });
}

async function editField(
  ui: UI,
  field: Field,
  current: unknown,
  models: string[],
  active: () => boolean,
): Promise<{ value: unknown } | undefined> {
  const label = `${field.section}.${field.key}`;
  if (field.key === "model" || field.key === "defaultModel") {
    const choice = await selectSetting(
      ui,
      label,
      [
        { id: "reset", label: RESET, currentValue: "" },
        ...models.map((model) => ({ id: model, label: model, currentValue: "" })),
      ],
      typeof current === "string" ? current : undefined,
    );
    return choice === undefined ? undefined : { value: choice === "reset" ? undefined : choice };
  }
  const values = field.enum ?? (field.type === "boolean" ? ["true", "false"] : undefined);
  if (values) {
    const choice = await ui.select(label, [RESET, ...values]);
    if (choice === undefined) return undefined;
    return {
      value: choice === RESET ? undefined : field.type === "boolean" ? choice === "true" : choice,
    };
  }
  const action = await ui.select(label, ["Edit value", RESET]);
  if (!active() || action === undefined) return undefined;
  if (action === RESET) return { value: undefined };
  const initial = current ?? field.default ?? (field.type === "array" ? [] : "");
  const input = await ui.editor(
    field.type === "string" ? label : `${label} (JSON ${field.type})`,
    typeof initial === "string" ? initial : JSON.stringify(initial, null, 2),
  );
  if (input === undefined) return undefined;
  return { value: field.type === "string" ? input : (JSON.parse(input) as unknown) };
}

export function registerBitesCommands(pi: ExtensionAPI): void {
  let generation = 0;
  pi.on("session_start", () => {
    generation++;
  });
  pi.on("session_shutdown", () => {
    generation++;
  });
  pi.registerCommand("bites", {
    description: "Configure pi-bites models, settings, and extensions",
    handler: async (_args, ctx) => {
      // Context getters expire on session replacement/reload. Nothing below captures ctx.
      const { ui, mode } = ctx;
      if (mode !== "tui") {
        ui.notify("/bites requires TUI mode.", "error");
        return;
      }
      const { cwd, modelRegistry, scopedModels } = ctx;
      // Pi exposes these as arrow functions, safe to call without a receiver.
      // oxlint-disable-next-line typescript/unbound-method
      const { reload, waitForIdle } = ctx;
      const owner = generation;
      const active = () => owner === generation;
      const available = modelRegistry.getAvailable();
      const models = available.map((model) => `${model.provider}/${model.id}`).sort();
      const childModels = scopedModels.length
        ? models.filter((id) =>
            scopedModels.some(({ model }) => `${model.provider}/${model.id}` === id),
          )
        : models;
      let scope: ConfigScope = "global";
      let selected: string | undefined;
      let changed = false;
      while (active()) {
        try {
          const configs = readConfigScopes(cwd);
          const config = configs[scope];
          const otherScope = scope === "global" ? "project" : "global";
          const rows: Row[] = [
            {
              id: "scope",
              label: "Save to",
              currentValue: scope,
              description:
                "Project values override global fields. Extension disable lists are unioned.",
            },
          ];
          for (const field of fields) {
            const local = valueAt(config, field);
            const inherited = scope === "project" ? valueAt(configs.global, field) : undefined;
            const overridden = scope === "global" && valueAt(configs.project, field) !== undefined;
            rows.push({
              id: `${field.section}.${field.key}`,
              label: `${field.section}.${field.key}`,
              currentValue:
                local === undefined
                  ? `inherit → ${display(inherited ?? field.default)}`
                  : display(local),
              description: `${field.description ?? ""}${overridden ? " Overridden by project config." : ""}`,
            });
          }
          for (const name of EXTENSION_NAMES) {
            const elsewhere = configs[otherScope].disable?.includes(name);
            rows.push({
              id: `disable.${name}`,
              label: `extensions.${name}`,
              currentValue: config.disable?.includes(name)
                ? "disabled"
                : elsewhere
                  ? `disabled (${otherScope})`
                  : "enabled",
              description: `Enable/disable in ${scope} config.${elsewhere ? ` Also disabled in ${otherScope}; enable there too.` : ""}`,
            });
          }
          selected = await selectSetting(
            ui,
            `pi-bites · ${scope} config · edits saved immediately`,
            rows,
            selected,
          );
          if (!active()) return;
          if (selected === undefined) break;
          if (selected === "scope") {
            const choice = await ui.select("Save settings to", ["global", "project"]);
            if (!active()) return;
            if (choice === "global" || choice === "project") scope = choice;
            continue;
          }
          const [section, key] = selected.split(".") as [string, string];
          let result: { value: unknown } | undefined;
          if (section === "disable") {
            const choice = await ui.select(`${key} · ${scope}`, [
              "Enabled in this scope",
              "Disabled in this scope",
            ]);
            result =
              choice === undefined ? undefined : { value: choice === "Disabled in this scope" };
          } else {
            const field = fields.find((field) => field.section === section && field.key === key);
            if (!field) continue;
            result = await editField(
              ui,
              field,
              valueAt(config, field) ??
                (scope === "project" ? valueAt(configs.global, field) : undefined),
              section === "subagents" ? childModels : models,
              active,
            );
          }
          if (!active()) return;
          if (result) changed = setConfigValue(cwd, scope, section, key, result.value) || changed;
        } catch (error) {
          if (!active()) return;
          ui.notify(
            `Failed to update config: ${error instanceof Error ? error.message : String(error)}`,
            "error",
          );
          // Invalid files must be repaired outside the UI; don't repeatedly reopen it.
          try {
            readConfigScopes(cwd);
          } catch {
            break;
          }
        }
      }
      if (changed && active()) {
        try {
          const apply = await ui.confirm(
            "Apply saved pi-bites settings?",
            "Reload Pi once it is idle? This stops any running or queued subagents. Choose No to keep settings saved for a later /reload.",
          );
          if (!active()) return;
          if (!apply) {
            ui.notify("Settings saved. Run /reload when ready to apply them.", "info");
            return;
          }
          await waitForIdle();
          if (!active()) return;
          await reload();
          return;
        } catch (error) {
          ui.notify(
            `Settings saved, but could not apply them: ${String(error)}. Run /reload to apply.`,
            "error",
          );
        }
      }
    },
  });
}
