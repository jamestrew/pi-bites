# pi-bites

A small collection of personal extensions for the pi coding agent.

## What's included

- **Codex V2-style subagents** — `default`, `worker`, and `explorer` roles with
  direct tools for spawning, messaging, follow-up tasks, waiting, and interruption.
  Children inherit parent permissions and work with or without Code Mode.
  Fleet shows read-only status above the editor: up to five agent rows and an
  overflow count, with elapsed time, usage, lifecycle, residency, and pending mail.
- **Codex-shaped tools for GPT models** — shell sessions, patches, web browsing,
  and local image viewing inside Pi's native `codemode`.
- **Automode** — model-reviewed bash-gate approvals for the main agent and
  subagents, using a Codex Guardian-style policy. `Alt+Y` cycles YOLO → Auto →
  Strict. Auto is the startup default; Strict denies rejected reviews without a dialog.
- **Fixed-token auto-compaction** — defaults to 200,000 tokens, or 85% of the
  model's context window if that's lower.
- **Inline context** — `$` completion for `$skill:name` and `$prompt:name`;
  `@path` inlines file contents or directory listings. Context loads without
  expanding the visible prompt. Attachments follow your text in the same user
  message, including steering, follow-up, and extension-origin input. Chat and
  editable history hide attachments; raw sessions and exports retain them.
- **`/usage` and `/context`** — session cost/token statistics and a breakdown of
  the active context window.
- **FFF-powered `@` file search** — fuzzy workspace file ranking, with Pi's
  normal completion as a fallback.
- **Session tracker** — track Pi panes across tmux sessions, with a status-line
  summary and a fuzzy pane picker.

## Installation

```bash
pi install git:github.com/jamestrew/pi-bites
```

Pi 1.4.0 or newer is required for public boundary compaction.

## Configuration

All settings are optional. Configure globally in `~/.pi/agent/pi-bites.json` or
per project in `.pi/pi-bites.json`. Project values override global values within
each section; `disable` lists are unioned.

```json
{
  "$schema": "https://raw.githubusercontent.com/jamestrew/pi-bites/master/pi-bites.schema.json",
  "bashGate": {
    "mode": "auto"
  },
  "autoMode": {
    "thinking": "low"
  },
  "autoCompaction": {
    "thresholdTokens": 200000
  },
  "disable": ["notifications", "spotme"]
}
```

Automode uses the active model unless `autoMode.model` is set to a
`provider/model-id`. `bashGate.mode` accepts `"auto"` (default), `"strict"`, or
`"yolo"`; `--yolo` fixes YOLO for the run. Safe commands use the tree-sitter fast
path in every mode. Auto escalates reviewer denials to the user; Strict and Auto
without UI deny them with the reviewer’s rationale. Session allowances apply only
to Auto. `disable: ["autoMode"]` disables the reviewer, not the gate: gated
commands fail closed without a human-only fallback (YOLO still bypasses review).

See the [configuration schema](pi-bites.schema.json) for all options and extension
names. Use `/bites` to edit models, settings, and extension toggles interactively.
Choose global or project scope; project fields override global fields. Reset removes
an override, exposing the inherited or built-in value. Model choices are searchable;
subagent choices respect the session's model scope. Rules and provider lists use a
JSON editor. Edits save immediately. On close, choose whether to apply them by
reloading once Pi is idle, or defer until a later `/reload`. Reloading stops running
and queued subagents; the confirmation warns before applying.
Extension disable lists are unioned: to re-enable an extension disabled in both
scopes, enable it in both.

### Tool activity groups

To fold adjacent `read` and `ls` calls, set this in `pi-bites.json` or enable
`toolActivity.enabled` in `/bites`, then reload:

```json
{
  "toolActivity": { "enabled": true }
}
```

Press **Alt+G** to open or close the groups. If another action uses **Alt+G**,
run `/tool-activity` instead. In Pi's fullscreen mode, click a group to toggle
it, then click a call to see its output. Pi's tool-output shortcut (**Ctrl+O**
by default) still expands tool output independently. Opting in also restores
Pi's native expansion for direct reads.

Only batches in one assistant response fold. Failed calls and calls with images
stay visible and break a group. Assistant prose and other tools, including Code
Mode, are unchanged. Folding affects only the interactive transcript.

### Code Mode sessions

Pi owns Code Mode and tool selection. For a shell-enabled setup, put this in Pi's
`~/.pi/agent/settings.json` or `.pi/settings.json` (not `pi-bites.json`):

```json
{
  "defaultTools": [
    "-read",
    "-bash",
    "+codemode",
    "+exec_command",
    "+write_stdin",
    "+web_run",
    "+view_image"
  ],
  "codemode": { "mode": "only" }
}
```

Any model can use this setup. File changes use `edit` and `write`; the subagent
collaboration tools stay direct. For shell-free sessions, select `read` and
leave out `bash`, `exec_command`, and `write_stdin`. Deselect `codemode` if you
want direct tools only.

- On Unix, `exec_command` returns output and an exit code or yields a `session_id`.
  Pass it to `write_stdin` to poll or add `stop: true` to stop the process group.
  Input is closed unless launched with `stdin: true`. This is a pipe, not a
  terminal: Ctrl-C sent as input does not interrupt the process. Each launch
  uses the existing bash gate. Successful scripts can leave a process running;
  failed or cancelled scripts stop only the processes they launched. Model
  switches keep processes alive, but leaving the branch, replacing the session,
  or reloading stops them. IDs in Code Mode's store do not reopen processes.
- `web_run` is only available on the stock `openai-codex` Responses route with
  Codex OAuth. It does not fall back to that account from other providers.
- `view_image` is only available on image-capable models. It validates local
  PNG, JPEG, and still WebP files and emits the original bytes. Files over
  32 MiB or 4096 pixels on either axis are rejected. Some smaller images still
  exceed the 128 MiB decode budget. Animated WebP and GIF are not supported.
  In Code Mode, use `image(await tools.view_image({path: "fixture.png"}))` to send
  the result to the model. A live work-Copilot vision comparison is still unverified.

Pi 1.4 drops model-ineligible tools from its active selection. If `web_run` or
`view_image` is missing after reloading, resuming, or changing branches, switch
to an eligible model and select the tool again.

The Codex adapter, `apply_patch`, and the `codexAdapter` config section and
routing options are retired. Pi does not migrate adapter selection checkpoints.
On old branches without a native tool loadout, shell tools are off unless
explicitly selected with `--tools`. To enable them after resuming, use Pi's tool
selector and run a turn to record the selection before reloading. Reselect only
the tools you intend to grant.

### Subagents

Set `subagents` inside either `pi-bites.json`. Project fields override global
fields individually; omitted fields inherit global settings, then built-in behavior.

| Field                    | Built-in behavior                                                                                                   | Accepted values                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `defaultModel`           | Inherit the parent model                                                                                            | Exact authenticated `provider/model-id` or unambiguous model ID                                    |
| `defaultReasoningEffort` | Inherit parent effort; when selecting a model, use Pi's per-model/global default, then `medium`, capability-clamped | `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`; must be supported by the selected model |
| `maxDepth`               | Uncapped nesting                                                                                                    | Integer 0–1024; root is depth 0, so 0 prevents children                                            |
| `maxConcurrent`          | Three children, sharing execution/residency budgets across descendants                                              | Integer 1–1024                                                                                     |
| `fleetView`              | Enabled, compact read-only Fleet                                                                                    | Boolean                                                                                            |

Explicit model/effort requests override configured defaults, then role policy
applies. All choices must respect the owning root session's authenticated model
scope; empty Pi scope permits all authenticated models. `scopeModels` is retired,
not an opt-out. Configure these defaults with `/bites`.

Settings are re-read on session start and `/reload`. Removing an effective setting
restores its built-in behavior on the next load; removing a project override exposes
any global value. Changing defaults does not replace retained children's selected
models or reasoning efforts on follow-up or runtime reload.

## Tmux integration

Add this to `.tmux.conf` after any theme or plugin that sets `status-right`:

```tmux
set -ag status-right ' #(dir=/tmp/pi-session-tracker-$(id -u); read -r pid < "$dir/session-tracker.pid" 2>/dev/null && kill -0 "$pid" 2>/dev/null && cat "$dir/session-tracker.status" 2>/dev/null) '
```

The segment shows `π` total Pi panes, `!` permission waits, `?` input waits, and
`▶` working panes. It stays empty when the tracker daemon is not running.

For an `Alt+S` pane picker with a terminal preview (requires `fzf`, `node`, and tmux popup support):

```tmux
bind-key -n M-s run-shell -b 'tmux display-popup -c "#{client_tty}" -E -w 90% -h 80% "node \"/path/to/pi-bites/bin/pi-sessions.mjs\" pick --client \"#{client_tty}\""'
```

Replace `/path/to/pi-bites` with your installation path. Type to filter, `Enter`
to focus a pane, or `Esc` to cancel. These integrations use an already-running
tracker; they do not start Pi or the daemon.

See [session-tracker details](docs/session-tracker.md) for cycling instead of picking,
preview controls, and refresh options.
