# Shared shell authorization

`registerBashGate()` returns a controller used by the ordinary `tool_call` hook and the managed `exec_command` tool. Capture its session handle while the Pi context is active:

```ts
const authorization = bashGate.captureSession(ctx);
// Later, after validating the actual nested arguments:
const execution = pinExecLaunch(args, stableToolContext);
return authorization.authorize(
  {
    toolCallId: nestedCallId,
    toolName: "exec_command",
    command: args.cmd,
    execution,
    signal: cellSignal,
  },
  () => execTool.execute(nestedCallId, args, cellSignal),
);
```

Every launch needs a distinct call ID, including calls within the same cell. The callback runs synchronously after the final authorization/ownership check; do not defer process creation inside it without checking the executor's cancellation signal. A denial or cancellation rejects this call without invoking its callback or cancelling sibling calls. The runtime decides how an unhandled rejection affects its cell.

The handle snapshots Pi dependencies, accepts per-call cancellation, and becomes unusable on session replacement, shutdown/reload, or a tree-navigation attempt. Capture a fresh handle from an active lifecycle context after those transitions (including cancelled navigation). Never retain and later dereference the original `ctx`. Authorizations record the actual command and ID in custom session entries; nested callers must not manufacture transcript tool calls.

Classification remains launch-only (`bash.command` and `exec_command.cmd`); `write_stdin` controls an already-owned process and does not request another launch approval. Native Code Mode invokes the same managed tool as a direct call.

Human prompts share a queue with parent subagent approvals. Reviews run independently; queued prompts recheck live session allowances. Dialogs receive abort signals, and cancellation settles callers even when a reviewer or UI does not cooperate. A non-cooperative displayed dialog retains its queue slot until it closes, preventing a competing dialog. Late choices cannot grant allowances or launch commands.

## Permission modes

`bashGate.mode` defaults to `auto`. `Alt+Y` cycles `yolo` → `auto` → `strict`; `--yolo` locks YOLO.

| Mode     | Tree-sitter safe | Reviewer allows | Reviewer denies/escalates            |
| -------- | ---------------- | --------------- | ------------------------------------ |
| `yolo`   | run              | not reviewed    | not reviewed                         |
| `auto`   | run              | run             | ask via `ui.select`; deny without UI |
| `strict` | run              | run             | deny with the rationale; never ask   |

Configured `bashGate.rules` remain part of classification. Reviewer errors fail closed in both reviewed modes. Auto offers “Allow once”, “Allow for session”, “Export command”, and “Deny”; allowances are ignored in Strict. There is no human-only/manual mode. Disabling `autoMode` disables the reviewer: gated commands fail closed rather than falling back to a human prompt. Disabling `bashGate` disables shell gating entirely.

Children send gated commands to the parent broker. It uses the parent’s current mode and owns child allowances; Auto escalations share the parent’s dialog queue, while Strict never waits for a person. Explicit deny-policy children still deny gated commands unless `--yolo` is set, preserving the existing policy ceiling.

API grounding: installed Pi 1.4.0 `docs/extensions.md` sections `tool_call`, `ExtensionContext`, dialog options, and session lifecycle; `docs/rpc.md` extension UI protocol.

## Pending execution context

Every production gate path supplies `execution` alongside the exact, untrimmed command. For direct and nested `exec_command` calls, the tool validates its arguments and pins the launch fields **before** waiting for approval. The executor uses the same fields, even if the session directory or shell settings change while approval waits. The parent broker forwards the child's projection unchanged.

The bounded projection is:

- `cwd`: absolute initial process working directory. Omitted/empty workdir uses the captured session directory; relative workdir resolves against it. Shell startup scripts or the command itself can subsequently change directories.
- `shell`: absolute executable path. Bare names resolve via `PATH`; relative paths resolve from the launch directory. Managed commands use Bash in place of fish for Bourne syntax.
- `login`: defaults true; Bourne shells receive `-lc` or `-c`. It does not imply `-i`.
- `stdin`: defaults false. Set it to true to open a writable pipe; no PTY is allocated.
- Stock `bash` supplies its initial `cwd` and optional `requestedTimeoutSeconds`. Its shell and prefix are host-owned. This projection does not claim to inspect custom host spawn hooks or sandbox execution. Existing approval-wait timeout compensation is unchanged.

`yield_time_ms` and `max_output_tokens` only control response waiting/output presentation, not the launched command, so they are excluded. The managed tools reject unknown input, including environment overrides. Host environment values are not copied into the review. No cell-wide approval, sandbox permissions, network controls, or reviewer investigation tools are introduced. Authorization IDs, human escalation, and version-1 authorization records retain their existing shape; execution context belongs to the pending review, not a reusable grant. Other trusted Pi extensions remain responsible for not rewriting an approved command in a later `tool_call` hook.

Upstream grounding: `/home/jt/projects/codex` was verified at research baseline `a62e98d18c6550e3bea152ed1b89d1e931dca961`. Synchronous Guardian's `core/src/tools/approvals.rs` projects resolved argv, cwd and tty into `core/src/guardian/approval_request.rs`. Pi intentionally retains exact shell text plus resolved shell/login fields instead of Codex argv, uses Pi settings and executor-specific directory semantics, and omits Codex permission/justification fields that Pi does not implement. Pi 0.87.1's extension `tool_call` contract permits in-place changes to prepared, validated input before execution; no deferred callback reads a captured extension context here.
