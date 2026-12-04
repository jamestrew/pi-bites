# Pi upstream review from 1.4.0 to 1.8.0

Reviewed on 2026-12-04. The installed system CLI and npm’s latest release both report **1.8.0**. This change aligns the two development pins and the Bun lockfile. The [review checkpoint](state.json) advanced to **1.8.0** on 2026-12-04.

The [fetched changelog](latest.md) contains seven releases and 385 bullets, including repeated feature summaries. Each bullet is accounted for below. The source references give the release version and the 1-based bullet positions within that release. Regenerate the snapshot with `bun .agents/skills/pi-upstream-watch/scripts/check-pi-upstream.ts`.

Both the system and npm CLIs passed offline Codemode execution and restored-tool selection probes. The selection probe checks a resumed session with Codemode disabled and restoration of the tool selection on both branches.

## Carrying this upgrade into #420

The upgrade and validation above apply to the adapter-based checkout. Keep those renderer fixes there. The native Code Mode branch deletes both `codex-adapter/native-rendering.ts` and its tests. For managed shell output on #420, the equivalent keybinding change belongs in `packages/ext/managed-tools/exec/command-tool.ts`. This comparison covers the local bookmark at `4c6256a8` and its follow-up at `620662e9`. [Issue #420](https://github.com/jamestrew/pi-bites/issues/420)

- Carry forward the Pi pins, explicit updater version, readonly render fixes, Bash Gate permission status, and shared test fixture updates. Run `bun run update:pi 1.8.0` on #420 to regenerate its lockfile with its image decoders and Undici alias. Port the dynamic skill-token assertion to the remaining context test. The managed-tool tests replace the other context case.
- Run `bun check`, `bun scripts/native-codemode-cli-smoke.ts node_modules/.bin/pi`, and `bun scripts/tool-selection-cli-smoke.ts node_modules/.bin/pi` on #420. Its selection probe loads the managed tools. Check managed skill discovery, child tool permissions, and managed process cleanup in the candidate's integration suite.
- The candidate's `docs/copilot-image-investigation.md` records matched offline image requests on Pi 1.4.0 and a waiver for the live check on that implementation. Live work-account vision remains unverified. A Pi 1.8.0 comparison needs the same Pi version, work account, exact model, and synthetic image on both revisions, with both models identifying the undisclosed contents.

## Adapt

### Readonly render output

Pi 1.6 caches `Container.render()` output and exposes it as readonly. The [read wrapper](../../packages/ext/tools.ts) and [usage dashboard](../../packages/ext/usage-dashboard.ts) now accept readonly lines. Both transform output by mapping to a fresh array.

Changelog bullets

- [1.6.0](latest.md#160) · 2

### SDK and catalog fixtures

Pi 1.5 adds `ExecResult.truncated`, shortens the prompt, updates the model catalog, caches highlighting, and corrects the faux provider’s usage accounting. The footer mock now returns `truncated`. The context fixtures derive the skill estimate from Pi’s formatted prompt, the cross-provider history tests select a current Anthropic model, the Codemode test initializes the theme, and the agent receipt test expects the corrected split between input and cache writes.

Changelog bullets

- [1.5.0](latest.md#150) · 7, 17, 22, 54, 79

## Leverage

### Configured expand shortcut

Pi 1.5 supplies `keyHint` in render contexts. The [Codemode renderer](../../packages/ext/codex-adapter/native-rendering.ts) uses it for its expansion rows and footer, with the existing fallback for older hosts. The renderer test checks a remapped shortcut on live and restored display data. Other renderer paths can adopt the host formatter as they are touched.

Changelog bullets

- [1.5.0](latest.md#150) · 10

### Permission status and custom dialogs

Pi 1.5–1.6.1 can report blocked status for inline and overlay components, and supply a kind for built-in dialogs. [Bash Gate](../../packages/ext/bash-gate/automode-escalation.ts) now reports `permission` when it asks a human about a command. The [configuration picker](../../packages/ext/config-ui.ts) could use the custom dialog option if it needs terminal program status.

Changelog bullets

- [1.6.1](latest.md#161) · 3, 6
- [1.5.1](latest.md#151) · 13
- [1.5.0](latest.md#150) · 12, 26

### Usage in native session statistics

Pi 1.8 can include external model calls in native session statistics via `pi.appendUsage()`. Pi 1.5 also distinguishes provider-billed cost. [Subagent usage](../../packages/ext/subagents/usage.ts) goes to a sidecar read by the [footer](../../packages/ext/footer/index.ts) and [dashboard](../../packages/ext/usage-dashboard.ts). Before wiring this up, route each delayed child event to its owning parent session, define branch and resume behavior, and account for historical sidecar entries without duplicating cost.

Changelog bullets

- [1.8.0](latest.md#180) · 5, 11
- [1.5.0](latest.md#150) · 13

### Package update notes

Pi 1.5–1.5.1 picks up a package changelog and reports extension updates, prerelease versions, and stale registry metadata. [Release automation](../../scripts/release.ts) currently ships without a root changelog. Consider packaging release notes when there is a source for them.

Changelog bullets

- [1.5.1](latest.md#151) · 6, 9, 35
- [1.5.0](latest.md#150) · 1, 6, 56

### Replacement diagnostics

Pi 1.6 exposes `takeUnreportedDiagnostics()` to SDK hosts. [Embedded subagents](../../packages/ext/subagents/agent-runner.ts) could consume this when reporting why a child loaded with missing resources or a fallback model. Keep normal extension error reporting in place.

Changelog bullets

- [1.6.0](latest.md#160) · 32

## Watch

### Schema and tool exposure

Pi 1.5–1.6 migrates tool validation to JSON Schema, improves search and schema projection, fixes strict-tool transport, and preserves unrelated active tools on restoration. The [adapter contracts](../../packages/ext/codex-adapter/owned-tool-contracts.generated.json) use JSON Schema and [native registration](../../packages/ext/codex-adapter/native-registration.ts) reconciles selection. The [tool overrides](../../packages/ext/tools.ts) supply no custom `GrepOperations.readFile`. Keep the selection and validation coverage, and check the host’s coercion and omission rules when defining new tools.

Changelog bullets

- [1.6.0](latest.md#160) · 15, 30, 51–54
- [1.5.1](latest.md#151) · 7–8, 47–49, 85–86, 89, 98
- [1.5.0](latest.md#150) · 5, 16, 28, 50–51, 58, 78

### MCP and image generation

Pi 1.5–1.8 improves MCP protocol and transport handling and adds image providers and model APIs. [Managed Codemode](../../packages/ext/codex-adapter/native-registration.ts) exposes host-discovered tools. This repo supplies neither an MCP client nor OpenRouter image model definitions. Let Pi handle transport and revisit custom image API names if the repo begins shipping such definitions.

Changelog bullets

- [1.8.0](latest.md#180) · 1–2, 4, 8, 10, 12–13, 18, 24
- [1.7.0](latest.md#170) · 2, 6, 9, 24
- [1.6.1](latest.md#161) · 48
- [1.5.1](latest.md#151) · 32–33, 45, 93–97
- [1.5.0](latest.md#150) · 20, 32, 46

### Session placement, inputs and teardown

Pi 1.5–1.8 changes session storage for files opened by path, preserves resume arguments, and fixes shutdown, tree navigation, compaction accounting, queueing, and SDK and RPC events. The only direct `SessionManager.open` call is the [native test harness](../../packages/ext/codex-adapter/test/native-session.ts), which reopens a saved file. [Subagents](../../packages/ext/subagents/agent-runner.ts), [session tracking](../../packages/ext/session-tracker/index.ts), [auto-compaction](../../packages/ext/auto-compaction.ts), and the [RPC smoke](../../scripts/tool-selection-cli-smoke.ts) use affected lifecycle surfaces. Keep explicit cleanup, cancellation, and session-owner checks. Pass a custom session directory if a future production caller needs siblings stored alongside an opened file.

Changelog bullets

- [1.8.0](latest.md#180) · 7, 9, 21, 27–28, 30, 33
- [1.7.0](latest.md#170) · 1, 5, 7–8, 16–18, 20
- [1.6.1](latest.md#161) · 15, 18–19, 28, 31–32
- [1.6.0](latest.md#160) · 13, 19, 25, 27, 33–37, 41, 44, 47, 61
- [1.5.2](latest.md#152) · 1–3
- [1.5.1](latest.md#151) · 29, 31, 34, 36, 44, 50–51, 57, 63–64, 69–73
- [1.5.0](latest.md#150) · 35, 60–62, 68, 96

### Shells, stock tools, and subprocess contracts

Pi 1.5–1.8 fixes shell output, cancellation, filesystem matching, and large reads and adds structured spill-file errors. [Tool overrides](../../packages/ext/tools.ts) inherit stock read and edit behavior. The [Codex launch context](../../packages/ext/codex-adapter/exec/launch-context.ts) selects the shell executable and the [bundled bridge](../../packages/ext/codex-adapter/exec/binary.ts) runs on Linux. The 1.8 Git Bash environment transport would matter if the bridge gains Windows support. Existing `pi.exec` callers already check for nonzero exit status.

Changelog bullets

- [1.8.0](latest.md#180) · 6, 29
- [1.7.0](latest.md#170) · 19
- [1.6.1](latest.md#161) · 7, 17, 24, 30
- [1.6.0](latest.md#160) · 10, 14, 17–18, 23, 28–29, 48
- [1.5.1](latest.md#151) · 28, 30, 37–41, 46, 53, 56, 74–75, 99
- [1.5.0](latest.md#150) · 29–30, 38, 42, 66, 69–70

### TUI input and terminal rendering

Pi 1.5–1.8 fixes terminal input, markdown, overlays, highlighting, images, and custom component repainting. [File search](../../packages/ext/file-search), [inline references](../../packages/ext/inline-references), and [the viewer](../../packages/ext/view/index.ts) use the host TUI. Keep their width, keybinding, and overlay tests. Host fixes apply where the extensions use host components.

Changelog bullets

- [1.8.0](latest.md#180) · 22, 25–26, 34–35, 49–51
- [1.7.0](latest.md#170) · 15, 21
- [1.6.1](latest.md#161) · 16, 22–23, 27, 46–47
- [1.6.0](latest.md#160) · 39–40, 42, 46, 58–60
- [1.5.1](latest.md#151) · 4, 18, 27, 43, 52, 60–61, 76–77, 80, 82, 91
- [1.5.0](latest.md#150) · 11, 25, 41, 45, 48–49, 59, 63, 65, 80–84, 92–95

### Markdown transformer options

Pi 1.5.1 adds custom messages, summaries, and tool output as optional transform surfaces. [Extension registration](../../packages/ext/index.ts) composes the local transformers under the default audience. Forward per-transformer options if any registration needs a different audience.

Changelog bullets

- [1.5.1](latest.md#151) · 11

### Provider routing, usage and model catalogs

Pi 1.5–1.8 updates provider defaults, retries, cache behavior, authentication, classifiers, and usage details. [Model resolution](../../packages/ext/shared/model-resolver.ts), [account handling](../../packages/ext/codex-account.ts), and [usage reporting](../../packages/ext/usage-dashboard.ts) use public models and usage data. There are no local `after_provider_response` handlers or host model overrides for the listed retired defaults. Check provider-specific behavior if a configured child model disappears or usage changes. Consider host classifiers only in a separate change to the [session tracker’s classifier](../../packages/ext/session-tracker/index.ts).

Changelog bullets

- [1.8.0](latest.md#180) · 3, 14–17, 20, 32, 37, 39–48
- [1.7.0](latest.md#170) · 3, 10–14, 22–23
- [1.6.1](latest.md#161) · 1, 5, 8–12, 14, 21, 25, 29, 33–45
- [1.6.0](latest.md#160) · 1, 3–7, 9, 11–12, 24, 26, 43, 45, 49–50, 55–57, 62
- [1.5.2](latest.md#152) · 4
- [1.5.1](latest.md#151) · 1–3, 5, 10, 12, 14–17, 19–26, 42, 55, 58, 65, 68, 78–79, 81, 83–84, 87–88, 90
- [1.5.0](latest.md#150) · 4, 8, 14–15, 19, 21, 27, 34, 40, 53, 55, 67, 74–77, 85–91

### Package loading, trust and dependencies

Pi 1.5–1.8 tightens trust, package resolution and dependency handling and adds custom self-update commands. [Extension startup](../../packages/ext/index.ts) runs through the host, while [the dependency updater](../../scripts/update-pi.sh) aligns this repo’s SDK packages. Use `bun run update:pi 1.8.0` to select the version explicitly when Bun places the existing local executable on PATH.

Changelog bullets

- [1.8.0](latest.md#180) · 19, 38
- [1.6.1](latest.md#161) · 26
- [1.6.0](latest.md#160) · 8, 16, 21, 31, 38
- [1.5.1](latest.md#151) · 54, 66
- [1.5.0](latest.md#150) · 3, 9, 18, 23–24, 31, 33, 43–44, 47, 52, 57, 64, 71, 73

### Transcript notices

Pi 1.6.1 replaces `showCacheMissNotices` with per-notice settings. The [pi-bites configuration](../../packages/ext/config.ts) has no references to the old setting. Use the new keys when documenting Pi notices.

Changelog bullets

- [1.6.1](latest.md#161) · 2, 4

### Codemode sandbox output

Pi 1.5–1.8 accepts scripts that declare local names matching sandbox globals, preserves non-finite console values, and reduces streaming parse work. The [adapter](../../packages/ext/codex-adapter/native-registration.ts) delegates execution to native Codemode. No local executor needs these changes duplicated.

Changelog bullets

- [1.8.0](latest.md#180) · 31
- [1.5.1](latest.md#151) · 92
- [1.5.0](latest.md#150) · 2, 39

## Ignore

### Stock UI and distribution features

The repository has no custom HTML exporter, session-sharing integration, install telemetry, or first-run setup. It does not carry upstream AuthStorage tests.

Changelog bullets

- [1.8.0](latest.md#180) · 23
- [1.7.0](latest.md#170) · 4
- [1.6.1](latest.md#161) · 13, 20
- [1.6.0](latest.md#160) · 20, 22
- [1.5.0](latest.md#150) · 36–37

### Upstream examples

The repo uses embedded SDK sessions and its own UI. It imports none of upstream’s overlay, subagent, plan-mode, todo, or native sandbox examples.

Changelog bullets

- [1.8.0](latest.md#180) · 36
- [1.5.1](latest.md#151) · 59, 62, 67
- [1.5.0](latest.md#150) · 72, 97
