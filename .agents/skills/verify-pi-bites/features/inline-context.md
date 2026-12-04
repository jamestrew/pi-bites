# Inline context

Reference files, skills, and prompt templates from the editor. Pi sends the attached content in the user message and keeps the visible prompt compact.

## Sub-features

- `inline-file` attaches the contents of an `@path` in the prompt.
- `inline-skill` resolves a `$skill:name` reference.
- `inline-template` resolves a `$prompt:name` reference.

## How to get to it (user POV)

Type the reference as part of a prompt. Use the editor completion menu when filling the path or name, then submit the prompt.

## Driving it with tmux

Preconditions are a healthy pane, the seeded `context.txt`, `verify-skill`, and `verify-prompt` resources from Launch, and a saved session.

- **Compose.** Type `keys -l 'Check @context.txt $skill:verify-skill $prompt:verify-prompt and reply.'`. Run `capture inline-before` and check the exact references in the editor.
- **Submit.** Run `keys Enter` and await `done` from the fixture. Capture `inline-after`. Confirm the compact chat message retains the reference text and omits the three attachment bodies.
- **Read persisted evidence.** Find the session under `"$run/agent/sessions"`. Copy the matching JSONL to the evidence directory. Check the user-message record contains all three markers `VERIFY_FILE_BODY`, `VERIFY_SKILL_BODY`, and `VERIFY_PROMPT_BODY`. The assistant's reply alone proves only that the turn completed.

## Gotchas

- Keep single quotes around a literal prompt containing dollar-prefixed references.
- This prompt tests typed references. For a completion change, drive each affected prefix from an empty editor, capture the menu, and accept the intended item before submitting.
- Inspect both the transcript and saved user message. Attachment bodies belong in the persisted user message and are hidden in the visible transcript.
