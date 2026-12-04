# Configure pi-bites

Use the settings picker to edit a scope and confirm how an effective value changes after reload.

## Sub-features

- `settings-open` opens the settings picker and shows its current scope.
- `settings-save` writes a project override.
- `settings-reload` applies the override to the running session.

## How to get to it (user POV)

Submit `/bites` in the Pi editor. Select `Save to`, then select a setting in that scope. Close the picker to choose whether to reload.

## Driving it with tmux

Preconditions are a fresh run with Bash Gate reporting `AUTO` and no project override.

- **Open.** Run `keys -l '/bites'; keys Enter`. After submission, run `await_text 'pi-bites · global config'; capture settings-open`.
- **Scope.** Select `Save to` with `keys Enter`. Confirm the scope dialog shows `project` and choose it using `keys Down Enter`. Run `await_text 'pi-bites · project config'`.
- **Save.** Run `keys -l 'bashGate.mode'; keys Enter`. In the value dialog, select `strict` by its label with Down and Enter. Check the picker shows `strict` on the `bashGate.mode` row. Capture `settings-save` and copy `"$run/project/.pi/pi-bites.json"` to `"$proof/project-pi-bites.json"`. Verify its `bashGate.mode` is `strict`.
- **Apply.** Run `keys Escape`, await `Apply saved pi-bites settings?`, and capture `settings-apply`. Select Yes with Enter. Wait for `STRICT` on the main editor; run `capture settings-reloaded`. Reopen `/bites` and select the project scope again to verify the saved value.

## Gotchas

- `/bites` starts in the global scope on each invocation.
- The picker writes on edit. The final dialog separately controls reload. The scratch pane has no user agents to stop.
- Check the highlight before committing a value. Selector ordering may change when the schema gains values.
