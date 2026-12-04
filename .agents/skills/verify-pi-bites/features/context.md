# Context inspector

Inspect context usage at the active model's window or save the prompt and tool definitions to Markdown.

## Sub-features

- `context-summary` displays estimated usage, tool categories, and free space.
- `context-detail` expands the tool and resource breakdown.
- `context-export` writes a Markdown file with the model, prompt, and tool definitions.

## How to get to it (user POV)

Submit `/context`, `/context all`, or `/context log` from the Pi editor.

## Driving it with tmux

Preconditions are a healthy pane with the offline model selected and an empty editor.

- **Summary.** Run `keys -l '/context'; capture context-summary-before; keys Enter`. After the editor submits the command, run `await_text 'Context Usage'; capture context-summary`. Check the `Free space` and `/context all to expand` lines. Run `keys q` to close.
- **Breakdown.** Run `keys -l '/context all'; capture context-detail-before; keys Enter`. After submission, run `await_text 'System tools ·'; capture context-detail`. Check for an item row such as `read:` or `spawn_agent:` below the tool category. Run `keys q` to close.
- **Export.** Run `keys -l '/context log'; capture context-export-before; keys Enter`. After submission, wait for the `context.md` notification and run `capture context-export`. Find the exported file with `find "$run/tmp" -name context.md -print`. Copy it to `"$proof/context.md"` and check for `native-cli-smoke/model`, `<system-prompt>`, and `<tools>`.

## Gotchas

- The editor can use the first Enter to accept a completion. Press Enter again once the full command is in the editor and the completion list closes.
- The file export goes to Pi's temporary directory. The launcher sets `TMPDIR` so the export stays within this run until copied.
- Counts vary with the Pi version and enabled tools. Assert labels, actual tool names, and the selected model.
