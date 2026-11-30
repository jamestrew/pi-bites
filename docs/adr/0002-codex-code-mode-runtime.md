# Use the standalone Codex host for Code Mode

Status: Superseded by [#420](https://github.com/jamestrew/pi-bites/issues/420).

Pi supplies Code Mode without a replacement registration or forced settings. Managed shell sessions, Codex web search, and image loading are ordinary TypeScript tools. No adapter Rust helper or Codex contract is needed.

The sections below describe the historical decisions. For current setup, see the [README](../../README.md#code-mode-sessions).

Source definitions and supported deviations: [Code Mode contract baseline](../code-mode-contract/README.md).

Adopt Codex's standalone V8 host to evaluate Code Mode JavaScript, with Pi-bites executing the delegated tool calls. Owning a native runtime dependency is preferable to reimplementing Codex's JavaScript execution, helpers, and yielding behavior.

Distribute the pinned Linux x64 and arm64 host through the official Codex GitHub release. Users supply it as a required Code Mode dependency named `codex-code-mode-host` on Pi's `PATH`. The explicit installer places the executable in `~/.local/bin` by default, accepts `--install-dir`, and retains license notices beneath the chosen directory; package managers may place it elsewhere on `PATH`. Keep source provenance, checksums and license records in Git; keep the large executables out of Git. Startup never downloads a host. A missing or crashed host produces a visible failure with manual installation guidance without silently switching the tool interface; disabling the adapter remains the explicit fallback.

Packaging decision updated on 2026-09-09: this replaces the original bundled-binary decision to avoid adding approximately 90 MB of native executables to repository history.

Host discovery updated on 2026-09-12: resolve the first executable on `PATH` instead of requiring a fixed data-directory path, allowing shell environments and package managers to control installation. Protocol negotiation remains required; lookup does not verify release identity.

Runtime state belongs to the current conversation branch. Leaving the supported model scope, navigating to another branch, session replacement, reload, or shutdown cancels outstanding cells, terminates adapter-owned shell sessions, and clears stored values with visible feedback; switching between supported GPT models preserves that state. Saved transcripts do not restore runtime state. This prevents inaccessible work and values from surviving after the conversation that established them is no longer active.

Cancelling an individual cell terminates shell sessions created by that cell while leaving other cells' sessions alone. Normal cell completion may leave a resumable shell session running.

Keep runtime execution, Pi-side validated/authorized dispatch, and presentation separate. Preserve the pinned host source unchanged, with packaging and Pi adaptations outside it. The host protocol does not export descriptions; the pinned library builder supplies the generation seam. Bound output and retained trace/state data, and preserve existing native/shell limits. Pi extension contexts are ephemeral: snapshot stable dependencies before asynchronous work and test stale getters that throw.

Nested discovery (#304) uses the existing pinned host metadata global. Discovery has no lifecycle state and requires no host upgrade; see the [exposure policy](../code-mode-contract/historical-baseline.md#nested-discovery-policy-304-2026-09-12).

## Historical agent ownership amendment (#305; superseded for agents by #352)

The cell/shell cleanup policy above does not make subagents cell-owned. A committed
agent outlives normal cell completion and cancellation; cancelling `wait_agent`
removes its waiter, not its children. Exposure switches preserve session-owned agent
identities and restore controls through the other entry point. The subagent controller
owns generations, capacity, recoverable conversations, approvals, and delivery;
branch/session replacement, reload, and shutdown invalidate old-owner operations and
stop live work without delivering into another conversation. Explicit reopen uses
manager-owned recoverable data and current permissions. See the
[V1 commit boundaries](../../packages/ext/subagents/CODEX_V1.md#cancellation-and-navigation-ownership):
accepted input, interruption, shutdown, and published children cannot be promised
atomic rollback when a cell loses its result. Resume reserves capacity while reopening
and rolls back failed reopening, rather than waiting for the next turn to reserve.

The #278 parity audit confirms that interruption is not a final V1 wait status.
Selected waits continue across an interrupted turn and release on a later final
status or explicit close. Settled open conversations accept subsequent input with
or without `interrupt: true`; neither completion nor interruption releases capacity.

## Direct V2 task ownership (#352)

Agent ownership is independent of Code Mode and provider selection. Direct controls
remain available across model switches without replacing the controller. Completed
turns release execution capacity; eligible idle runtimes can unload while task paths,
history and root-tree ownership remain recoverable in the live manager. Queue-only
messages and follow-up reload known identities under current permissions. Mailbox
wait cancellation removes only the waiter. Interrupt stops one turn, not descendants.
Navigation/replacement/reload/shutdown still retire conversation-owned work. Historical
saved display data never restores runtime ownership. See the
[V2 commit points](../../packages/ext/subagents/CODEX_V2.md).

## Native parent amendment (#369)

For parent sessions, the accepted [native parent contract](../code-mode-contract/native-parent.md)
supersedes runtime-specific statements above: use Pi 0.99.1 native `codemode`,
registry discovery, one-shot finalization and native nested rendering/persistence.
No parent V8 host, live cells or exec/wait facade remain. Keep the bounded model
scope, concrete capabilities, shared per-launch authorization and route restrictions.
The child path retains this historical host contract until its separate migration.

## Native SDK child amendment (#370)

The native amendment above also applies to SDK children. Parent and child sessions
share native registration, one-shot execution, ownership cleanup and per-launch
authorization. Explicit SDK builtin factories and the child's registry ceiling keep
parent permissions separate from discovery. Direct V2 collaboration remains
independent; see the [native adapter contract](../code-mode-contract/native-parent.md).
The historical host code/tests await separate retirement, not a selectable fallback.

## Host retirement and one-shot tradeoff (#371)

The standalone-host decision is superseded for all sessions by Pi 0.99.1 native
one-shot execution. Native workers, heap/metadata/output bounds and retained
concrete tool limits replace host IPC/RSS/cell supervision. Branch/session changes,
reload, shutdown and leaving scope still clear owned shells/store/navigation;
supported GPT switches preserve stores/shells. Finalization aborts pending calls,
while normal completion retains returned shell sessions and explicit cancellation
terminates only its owned launches. Saved transcripts never restore resources.
See [native ownership and limits](../code-mode-contract/native-parent.md).
