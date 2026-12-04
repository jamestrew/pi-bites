# Pi-bites verification map

Use the [skill's launch and Doctor steps](../SKILL.md) before opening a recipe. Every recipe starts from a new disposable pane and profile with the pinned CLI and the offline fixture model. It uses the `keys`, `screen`, `capture`, and `await_text` functions from Launch.

- [Context inspector](context.md) covers the summary, detailed breakdown, and Markdown export.
- [Configure pi-bites](settings.md) covers scope selection, saving a setting, and applying it on reload.
- [Inline context](inline-context.md) covers the prompt editor and persisted file, skill, and template references.
- [Usage dashboard](usage.md) covers a clean profile, usage from a saved turn, and the insights view.

Record each entry point exercised. If a recipe fails to reach the expected state, save the last screen and name the failed step. The seeded model and content allow repeatable TUI tests. The recipes make no claims about a provider's model behavior.
