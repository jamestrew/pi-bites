---
name: verify-pi-bites
description: Verify pi-bites through Pi's terminal UI and CLI after extension, lifecycle, rendering, or Pi-version changes. Launch an isolated session, drive the mapped user paths, and capture terminal and session evidence.
---

# Verify pi-bites

Read the [feature map](features/README.md). Start a fresh run for each recipe. The primary surface is the interactive Pi TUI. RPC and JSON probe the host's CLI behavior.

## Launch

From the repository root, run `bun install --frozen-lockfile` if the pinned dependencies are missing. Use Bash, tmux, Bun, Node, and `rg`. The [launcher](scripts/run.sh) loads the root extension entry point and stock Code Mode as in `bun run dev`. It selects the existing offline probe provider at the model boundary and seeds scratch file, skill, and template resources. It disables the shared tracker and notifications for this run.

Set up the following handles in one Bash shell. Use the same values if driving across calls.

```bash
verify=.agents/skills/verify-pi-bites/scripts/run.sh
run=$(mktemp -d /tmp/pvb.XXXXXX)
proof=$(mktemp -d /tmp/pi-bites-proof.XXXXXX)
trap '"$verify" cleanup "$run"' EXIT
"$verify" launch "$run" "$proof"

pane() { tmux -S "$run/tmux" "$@"; }
keys() {
  printf 'send-keys %s\n' "$(printf '%q ' "$@")" >> "$proof/actions.txt"
  pane send-keys -t verify:0.0 "$@"
}
screen() { pane capture-pane -p -t verify:0.0; }
capture() { screen | tee "$proof/$1.txt"; }
await_text() {
  for attempt in {1..50}; do
    if screen | rg -F -- "$1" >/dev/null; then return 0; fi
    sleep 0.1
  done
  capture timeout
  return 1
}
await_text 'native-cli-smoke/model'
"$verify" doctor "$run" | tee "$proof/doctor.txt"
capture ready
```

Ready means the pane displays the selected model in the editor footer and Doctor reports a live process. The temporary profile, project, and tmux socket support parallel runs.

## Doctor

Run `"$verify" doctor "$run"` before sending keys to an existing run. It reads the dedicated pane's status and footer. Check `"$proof/launch.txt"` for the pinned CLI version and entry points. On startup failure, capture the pane and the launch error, then clean up that run.

## Drive

Open the matching feature file. Use `keys -l '/context'` for literal input and `keys Enter` for a keypress. After Enter accepts a slash command or argument completion, check that the editor still shows the completed command and press Enter again. Await a stable label or a saved artifact before proceeding.

For Pi upgrade checks involving the native Code Mode CLI or tool selection on resume and tree navigation, also run the existing offline probes from the repo root.

```bash
bun scripts/native-codemode-cli-smoke.ts node_modules/.bin/pi
bun scripts/tool-selection-cli-smoke.ts node_modules/.bin/pi
```

Save their command, output, and exit status with the TUI evidence when relevant. They cover JSON and RPC routes. Use the matching TUI recipe for interactive behavior.

## Evidence

Keep `launch.txt`, `doctor.txt`, and `actions.txt` in `$proof`. Capture a pane before submission and after the expected state. For changes that write files or messages, copy the relevant file or session record to `$proof` and check its content. Identify the feature ID and entry point in the filenames or report. Name missing preconditions and the affected entry points.

The fixture's model emits synthetic replies. Pi drives real extension commands, rendering, native tools, and session writes. The launch disables MCP and uses the offline provider so verification skips live model requests. A real route check requires a separate setup and evidence of that route.

## Cleanup

Run `"$verify" cleanup "$run"` after success or failure, then clear the exit trap. Confirm `test ! -e "$run"` and `test -s "$proof/actions.txt"` for a completed drive. The helper closes the named tmux server and removes scratch state. Evidence remains at `$proof`. Update the map with `/maintain-verification-skill` when entry points change.
