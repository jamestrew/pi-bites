# Present nested operations as ordinary tools

Status: Superseded by [#420](https://github.com/jamestrew/pi-bites/issues/420).

Use Pi’s native Code Mode declaration preparation and nested rendering. pi-bites registers standalone renderers for its own tools but does not wrap Code Mode or replace its prompt.

The sections below describe the historical decisions. For current setup, see the [README](../../README.md#code-mode-sessions).

Source definitions and supported deviations: [Code Mode contract baseline](../code-mode-contract/README.md).

Reuse the five tools' existing renderers inside Code Mode results and hide raw JavaScript by default, preserving recognizable commands, patches, and other tool activity. Expansion exposes nested details; errors and images remain visible, and explicit script output is shown when there are no nested calls to display. This follows upstream's ordinary-tool presentation while avoiding its potentially empty display for successful standalone computations; UI visibility remains separate from model-visible output.

Render child traces inside the enclosing `exec`/`wait` result; do not manufacture independent Pi tool messages. Pi partial updates are UI events. Native yields and final results carry model-visible text/images, including queued notification text. Restored display details cannot restore live cells, stored values, or shell sessions. Bound retained trace data and keep images/error details usable under text truncation.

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

For parent and SDK child sessions, Pi's native one-shot codemode owns nested hooks,
parent IDs, usage, bounded persistence and restored rendering. There are no wait
observations, queued notifications or per-cell display owners. Native rows show
operation previews/errors and expanded retained details; script-only output and
explicit images remain visible. Concrete renderers still serve permitted direct
declarations activated by tool search. Historical display does not restore shells,
stores or workers. See [native presentation](../code-mode-contract/native-parent.md).

## Native hybrid presentation amendment

Native execution remains unchanged, but native-only nested presentation is superseded
by a display-only decorator. Keep Pi's highlighted JavaScript call renderer and
success/error indicators. Observe public nested execution events, retaining bounded
arguments and owned result/renderer snapshots in the parent result's `details`.
Reuse shell output and pre-mutation patch previews; explicit script emissions and
return values remain a separate Output section rather than being suppressed.

A thin decorator calls native execution once and forwards its partial updates with
display details. Shell partial events additionally publish display-only updates;
no second dispatcher, synthetic tool messages, authorization or usage contribution
is introduced. Images remain Pi-owned and explicitly emitted. Saved display cannot
restore resources. Aggregate input-token estimates cover emitted script text, not
all nested tool output. The original native renderer handles historical results
without hybrid snapshots.
