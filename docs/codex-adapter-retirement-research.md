# Codex adapter retirement research (#415)

[#415](https://github.com/jamestrew/pi-bites/issues/415) asks whether the Codex
adapter still earns its maintenance cost. Web search and `view_image` must stay,
including the working image path through the work Copilot provider. This note
reflects the repository at `8abb9671`.

## What the training evidence supports

OpenAI's historical Codex launch describes reinforcement learning on real coding
tasks across multiple environments. That establishes training for software
engineering, not a measured advantage for this repository's adapter.
The article concerns `codex-1`, an o3 variant, rather than today's GPT models.
[Introducing Codex](https://openai.com/index/introducing-codex/).

The Codex prompting guide gives stronger tool-specific evidence: it recommends
the exact `apply_patch` diff format because the model was trained on it, plus
the shell and planning tools. The same guide says dedicated file-reading and
directory-listing tools can work reliably with suitable instructions. Its
stated API model is `gpt-5.3-codex`. This supports a patch-format hypothesis,
not an assumption that every Codex signature or wrapper must be preserved.
[Codex prompting guide](https://developers.openai.com/cookbook/examples/gpt-5/codex_prompting_guide).

OpenAI reports 35% fewer patch failures in testing of GPT-5.1's named Responses
`apply_patch` tool. That comparison is not this adapter's nested JavaScript
tool versus Pi's `edit` and `write`, nor evidence about GPT-6 or Opus.
[GPT-5.1 prompting guide](https://developers.openai.com/cookbook/examples/gpt-5/gpt-5-1_prompting_guide).

**Finding:** the reviewed primary sources support investigating familiar tool
formats. They do not establish that retaining this whole adapter improves the
user's current workload. Absence of that comparison also does not prove parity
has no benefit.

## Claude's editing tools

Claude Code documents separate `Edit` and `Write` tools. `Edit` replaces an exact
`old_string` with `new_string` in one file, with optional `replace_all`. `Write`
creates or overwrites a file with complete `content`. Its documented built-in
tool list has no `apply_patch` equivalent. Running a patch program through
`Bash` would be a shell command, not the native editing interface.
[Claude Code tool behavior](https://code.claude.com/docs/en/tools-reference#edit-tool-behavior),
[Edit and Write inputs](https://code.claude.com/docs/en/hooks#edit).

The Anthropic Messages API separately offers `str_replace_based_edit_tool`.
Its commands are `view`, `str_replace`, `create`, and `insert`; the caller
implements their execution. That API tool is not Claude Code's `Edit` or
`Write`, and its replacement command takes old and new text rather than a
Codex-format patch.
[Anthropic text editor tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/text-editor-tool).

This repository's tools extension already exposes `edit` with `old_string`,
`new_string`, and optional `replace_all`, using `path` rather than Claude Code's
`file_path`. Stock Pi 1.4 instead accepts an `edits` array with `oldText` and
`newText`. Both use string replacement. The interface comparison suggests
familiar operations for Claude, not identical schemas or execution semantics.
[Pi-bites tools](../packages/ext/tools.ts),
[stock Pi 1.4 edit](https://github.com/earendil-works/pi/blob/v1.4.0/packages/coding-agent/src/core/tools/edit.ts).

This is an inference from the documented tools, not a training or performance result.
The reviewed Anthropic sources do not establish training on Codex's
`*** Begin Patch` format or show that it outperforms string replacement for
Claude. They also do not establish that Claude cannot use patches. No Claude
comparison was run for this note.

## What the repository has measured

The historical discovery cutover records route smokes, usage, and shorter tool
descriptions. It explicitly reports no paired baseline or repeated performance
benchmark. Description characters and cache reads do not establish cheaper or
better completed coding tasks. [Cutover evidence](code-mode-contract/cutover.md).

The native migration checks grammar acceptance, discovery, shell polling, image
emission, approvals, and child execution. Its adapter-enabled and disabled
probes use different scenarios or routes. They are compatibility checks, not a
controlled coding-quality comparison. [Native validation](code-mode-contract/native-validation.md).

## What can stay without the adapter

Pi already owns the JavaScript runtime, sandbox, and discovery. The adapter
still owns tool replacement, model eligibility, selection reconciliation,
owned-tool lifecycle, and supporting prompts and rendering.
[Registration](../packages/ext/codex-adapter/native-registration.ts).

The repository pins Pi 1.4.0. With `codemode.mode` set to `"only"`, callable
`direct` tool declarations move under Code Mode, but `model-only` collaboration
tools stay direct. Stock Pi does not
supply built-in web search or a managed shell-session interface.
[Dependency pin](../package.json),
[Pi 1.4.0 Code Mode](https://github.com/earendil-works/pi/blob/v1.4.0/packages/coding-agent/docs/codemode.md),
[tool exposure](https://github.com/earendil-works/pi/blob/v1.4.0/packages/coding-agent/docs/extensions.md#tool-exposure),
[core tools](https://github.com/earendil-works/pi/tree/v1.4.0/packages/coding-agent/src/core/tools).

The proposed direction is stock Code Mode plus independently useful tools:

- Keep `web_run` and `view_image` rather than requiring Codex model eligibility
  to obtain either capability. Retain execution-time eligibility checks.
  Whether non-GPT models gain access is a separate product decision.
- Preserve web authentication and destinations: the stock Codex route, explicitly
  allowlisted compatible Responses providers, and personal fallback only when
  explicitly enabled. Direct `openai` does not imply legacy search access.
  Preserve auth-scoped navigation, citations, and request bounds. Send only the
  explicit search arguments and tool-owned metadata, without attaching the session
  transcript or project context.
  [Web tool](../packages/ext/codex-adapter/web-run/tool.ts),
  [route compatibility](code-mode-contract/openai-compatibility.md).
- Preserve the bounded image helper and structured output that lets native Code
  Mode emit a real Pi image block via `image(...)`. The work trace
  shows HTTP 200 after a tool image and HTTP 400 after a user attachment, but
  image bytes and history differ. A mocked small-PNG comparison found matching
  `read` and `view_image` payloads. Neither establishes work-account equivalence
  or the server's rejection cause. Retain the working path and validate its
  extraction with a synthetic image answer on that account, without changing
  policy headers or credentials.
  [Image investigation](copilot-image-investigation.md).
- Decide `exec_command` and `write_stdin` from actual background-process or
  interactive-input needs. Pi 1.4.0's core `bash` has command and timeout inputs,
  not a process-session, PTY, polling, or stdin API. Preserve authorization,
  cancellation, and cleanup if the pair remains. Shell backgrounding alone is
  not equivalent managed execution.
  [Pi 1.4.0 bash](https://github.com/earendil-works/pi/blob/v1.4.0/packages/coding-agent/src/core/tools/bash.ts),
  [owned-tool behavior](../packages/ext/codex-adapter/UPSTREAM.md).

Migration must also reconcile persisted `pi-bites:codex-tool-selection` entries
without losing displaced core tools or widening read-only and child selections.
Nested bash authorization, reviewer evidence, and child permission inheritance
need independent acceptance checks.
[Selection persistence](../packages/ext/codex-adapter/selection-persistence.ts),
[selection regressions](../packages/ext/codex-adapter/selection-persistence.test.ts),
[child capability checks](../packages/ext/subagents/test/agent-capabilities-e2e.test.ts).
Historical tool rendering also imports the adapter's patch parser and web
summary, so removing the directory wholesale would break callers.
[Tool-call formatting](../packages/ext/subagents/ui/tool-call-format.ts).

## Evidence that could change the decision

A proposed paired evaluation would compare the current adapter with stock Code
Mode plus the retained capabilities on representative fixes, multi-file edits,
and process workflows. Keep model, provider, reasoning effort, repository state,
permissions, and task instructions fixed. Repeat tasks and separate GPT results
from Opus results. Measure test-verified completion, edit failures and recovery,
human intervention, latency, and provider usage, not tool-call count alone.

If the simpler configuration regresses, restore one component at a time,
starting with `apply_patch` when failures concern editing. A repeatable benefit
could justify that component without restoring model-wide tool replacement.
The user still needs to decide the acceptable regression and maintenance tradeoff.
No comparative benchmark or new live provider probe was run for this note.
