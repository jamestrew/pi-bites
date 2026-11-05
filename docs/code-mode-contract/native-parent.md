# Native adapter (#369–#371)

Parent and SDK child GPT sessions use Pi 0.99.1's public `createCodemodeExtension()` factory and
native `codemode` tool. This supersedes the exec/wait runtime described in
[the historical baseline](historical-baseline.md) and [activation history](activation.md).
#371 removes the unused host, protocol/process/connection modules, cell/delegate
supervision, installer/build/smoke assets, host vendor and obsolete skipped suites.
There is no selectable runtime, renamed native tool, or exec/wait emulation.
GPT adapter scripts use `models: false`; outside adapter scope, native model helpers remain available.

## Selection and discovery

The bounded GPT-5.6/GPT-6/GPT-6.1/Sol scope and #365 route isolation are unchanged.
The adapter registers native codemode after resource loading, ahead of the CLI builtin
or SDK fallback in extension precedence, so both can load without collision warnings. The adapter
selects native codemode by default within its permitted registry/selection for all models.
Explicit `-codemode`, plain default-tool selections omitting it, SDK/CLI registry
restrictions, and removal of the active tool are respected. Non-adapter models
restore displaced core tools and nest them through native Code Mode instead of
enabling Codex-shaped tools or adapter prompts. Disabling the adapter restores
displaced core tools without removing selected native Code Mode. Reload also restores
those capabilities before removing the adapter, preserving explicit codemode disables.

The underlying selection and core displacement are checkpointed in versioned,
branch-local `pi-bites:codex-tool-selection` custom entries. Resume, reload and
`/tree` reconstruct this metadata before projection; unchanged checkpoints are
not appended again. Reload preserves codemode selection and restores underlying
cores during shutdown. Current registry ceilings, exclusions, settings and host-supplied
startup restrictions constrain recovery. The CLI entrypoint supplies parsed
`tools`/`noTools` policy; embedded children use their SDK registry ceilings, not
parent argv. Other SDK hosts using soft startup modifiers must pass their policy
to adapter registration explicitly because Pi does not expose it to extensions.
Only selection metadata is recovered, never authorization decisions or resources.

Legacy sessions without a checkpoint do not recover permissions from descriptions
or historical calls. For a session intended to have full core access, explicitly
reselect them once with `pi --resume --tools +read,+bash,+edit,+write`; subsequent
reconciliations checkpoint that selection. Read-only sessions must retain their
restricted selection instead.

Shell requires selected `bash`; patch requires `edit` or `write`. Inactive owned
tools are **hidden**, not merely removed from active declarations: native
`codemode`/`deferred` exposure would otherwise make them callable. Availability is
checked again at execution. Enabled tools use codemode exposure; unrelated tools
keep their exposure. V2 collaboration is model-only and never script-callable.
Child permissions recover the parent's underlying core capabilities and permitted
owned tool names without translating native entrypoints back into exec/wait.
The SDK runner explicitly loads a replaceable native codemode factory, tool-search and this
extension only; no discovered extensions execute. Its extension factory reapplies
child identity and collaboration registration on every reload. SDK `tools` supplies
a durable registry ceiling, so both script discovery and model-facing search omit
parent-forbidden or explicitly unselected tools even when factories register them.
Isolated RPC children still load no extensions.

GPT adapter sessions deliberately use native `on` mode to preserve unrelated direct
tools. Outside adapter scope, Pi's configured native mode and model helpers apply.
In native `only` mode, selected direct tools remain active and callable, but their
declarations move inside Code Mode. Model-only collaboration
stays direct; hidden tools stay inaccessible. Neither mode hides codemode/deferred
tools activated by search. Script `searchTools`,
`describeTool`, and `ALL_TOOLS` discover permitted tools without changing model
declarations. Separately enabled `tool_search` may activate permitted owned tools
as direct declarations. It cannot recover hidden capabilities. Full supported web
operations, citation and word-limit guidance come from the retained pinned web
description; initial browsing triggers and explicit credential policy remain.

## Script values

```js
const shell = await tools.exec_command({ cmd: "printf hello", login: false });
text(shell.output);
text(shell.exit_code);
text(await tools.apply_patch({ input: "*** Begin Patch\n...\n*** End Patch" }));
// The existing raw patch string also works through Pi's prepareArguments hook.
text(await tools.web_run({ search_query: [{ q: "query" }] }));
image(await tools.view_image({ path: "image.png" }));
```

Shell/stdin return typed output, timing, exit code and optional session ID fields;
ordinary nonzero exits remain inspectable values. Validation, authorization,
startup and helper-operation failures reject. Patch success returns mutation lists
and fuzz information, not renderer snapshots. Partial failures reject with the
existing applied-file/recovery feedback and are native error results. Web returns
text including citation markers; citation collection happens once in the concrete
executor. Images return an original-resolution data URL; explicit `image()` emits
it. Output schemas describe those programmatic values, not UI details.

Native scripts allow awaited parallel calls and return once, on completion. There
are no live cell IDs, outer waits, yielding promises, notifications, timers or V8
pragmas. Shell `yield_time_ms` still controls the initial process observation;
returned session IDs can be polled in later scripts. Native output budgets and
error text replace the old output headers and helper contract. Native first-line
`// @options: {"timeout_ms": 1000}` bounds a script; it is not a top-level tool field.

## Authorization and lifetime

Each actual validated shell launch calls the existing shared bash-gate policy
once, inside execute, using Pi's unique nested call ID and per-call cancellation
signal. The ordinary hook delegates exec_command authorization to this boundary;
it still gates core bash normally. Launch cwd/shell/login/TTY are pinned before
approval. Independent reviews proceed concurrently; human dialogs serialize and
recheck allowances. Cancellation rejects late approval before process creation.
Stdin remains outside command classification.

Pi aborts **pending** nested calls on success, failure, timeout or cancellation.
Completed launch calls are no longer pending: an unhandled script error does not
kill shells whose launch already returned. Explicit user cancellation additionally
terminates shells launched by that script, not unrelated sessions; normal completion
preserves them. Tests cover both distinctions rather than promise V8 fidelity.

Branch navigation, session start/replacement, leaving scope, reload and shutdown
abort the adapter generation and terminate owned shells. Known native JSON store
keys are cleared through the documented `codemode-store` entry format and public
`CodemodeStoreEntryData`; no private store or second sandbox is introduced. Native
writes commit only on successful scripts. Saved display never restores resources.
Supported-to-supported GPT switches preserve stores/shells; web navigation resets.
Stable dependencies are captured before awaits; cancellation tests invalidate real
Pi contexts and assert their getters throw before releasing late approval.

## Presentation and context

Pi owns execution, nested hooks, parent IDs, native metadata persistence and usage.
The adapter decorates presentation through public execution events: highlighted
native JavaScript remains visible, and nested rows reuse owned shell output and
pre-mutation patch render snapshots. Command output is visible without `text()`;
explicit script output and return values appear separately under Output. Native
error/image output behavior and full-output paths remain available. Historical
results without hybrid details retain the original native renderer.

Display snapshots live only in parent `details`, not model-visible content or
script values. They retain at most 128 calls and 1 MiB per script, with structural
limits and 8,192-character string previews. Collapsed views show the last eight
calls, owned collapsible details and eight output display lines; expansion exposes
available retained content. Omissions are explicit. Unrelated tools retain only
call metadata unless they fail; hidden capabilities never become callable.

A thin native execute decorator forwards partial updates and captures stable cwd
before awaiting. Nested partial events publish additional UI updates, never tool
messages or duplicate usage. Publishers deactivate on finalization or lifecycle
invalidation and ignore late events. Saved snapshots restore presentation only,
not shell sessions or stores. Aggregate approximate input-token counts measure
actual emitted script text, not all nested results. Direct tool declarations keep
their ordinary owned renderers.

Skill loading uses native codemode and emits shell output. Prompt composition is
additive; `/context` uses the same preview including browsing guidance. Native
loadout preparation owns callable-tool declarations and descriptions. The adapter
observes and forwards its synchronous preparation unchanged, passing those native
descriptions to `/context` while codemode is active. It does not regenerate
declarations or maintain another tool registry. Other extensions can still override
descriptions later, and provider-specific serialization remains the estimate
accuracy ceiling. No old exec/wait description is active.

## Native safety ceilings

Pi creates and closes a fresh worker per invocation, limits QuickJS heap to 256 MiB,
and aborts pending nested calls on finalization. Native nested metadata is bounded
at 256 calls, 8 KiB arguments per call and 32 KiB per result, without retaining nested
results. Output uses native truncation/spill behavior. Native scripts have no default
deadline; use the first-line timeout option for a bounded script. The former 64-cell
and host RSS/IPC limits have no live-cell/process counterpart; they are replaced by
worker lifetime, native heap/metadata limits and the retained concrete tool ceilings,
not by an unbounded shared V8 process.

The shell manager retains its 1 MiB live/8 MiB native output buffers, bounded session
history and process-group cleanup. Patch mutation queues/partial-failure feedback,
web request/body/process limits and image input/dimension/allocation limits remain.
See [UPSTREAM.md](../../packages/ext/codex-adapter/UPSTREAM.md). Explicit cancellation
and branch/session invalidation still terminate owned shells and reject late approvals.

## Verification and limits

`native-registration.test.ts` drives real registered sessions without a V8 host,
including all five capabilities, permissions, approvals/cancellation, store/shell
lifetime, script errors, discovery/search and restored native rendering. Existing
concrete tool tests remain. V2 exposure tests capture actual stock provider payloads
before transport for parents and native children. SDK capability scenarios cover
host-free typed shell execution/polling, parent selections, discovery/search, model
changes, reload/recovery and late approvals with real throwing stale contexts.
Obsolete host suites and their test-host overrides are removed, not skipped.

Migration-slice evidence is offline on Linux x64 with Pi 0.99.1. Its web transport
is an injected native helper fixture, not a live service. The separate
[#372 integrated validation](native-validation.md) records CLI/package loading,
SDK execution, live supported-route acceptance and remaining release limitations.
Neither the fixture nor an x64 pass establishes arm64 execution or direct OpenAI
subscription web/usage support.
