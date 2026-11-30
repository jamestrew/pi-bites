# Investigating Copilot image requests

## Adapter retirement: validation status

For [#420](https://github.com/jamestrew/pi-bites/issues/420), the local comparison
ran `image(await tools.view_image({path: "fixture.png"}))` in both the old adapter
(`3d92a038`) and the replacement on Pi 1.4.0. The stock Copilot Responses serializer
used the same `gpt-5.3-codex` model definition and a local fetch stub. The first
image-bearing requests matched: a 72-byte `image/png` with SHA-256
`eac423348d9c6c104420205ac27d81631a20806d7b80ca13d399d06467fb6bcb`, at
`input[2].output[1]` in `function_call_output`, with `detail: "auto"`,
`Copilot-Vision-Request: true`, and `X-Initiator: agent`. No request left the host.

**Live work-account vision is unverified.** The available credentials were personal;
the user waived the live check for this implementation. To verify at work, use the
synthetic fixture and tracer procedure below, but run `view_image` on **both**
sides: the old revision with its adapter, then the current revision with native
Code Mode and `+view_image` selected. Keep the Pi version, work account, exact model,
and fixture fixed. Compare the first image-bearing requests and require both models
to correctly identify the undisclosed contents. Matching serialization or HTTP 200
alone does not establish working vision. The `read` comparison below is historical.

[`scripts/copilot-trace.ts`](../scripts/copilot-trace.ts) is a temporary,
opt-in diagnostic extension. It is not loaded by the normal pi-bites bundle.
It records sanitized HTTP request metadata so we can compare Pi's `read` path
with the Codex adapter's `view_image` path.

## Why this exists

The reported anomaly is specific to a work Copilot account: image requests
normally fail with an organization-policy error, but the model appears able to
inspect images when using the Codex adapter. The goal is to explain that
difference, not to disable or work around the organization's policy.

The initial investigation found no separate vision backend in the current
adapter. `view_image` decodes a local file and returns an ordinary Pi image
block. It does not send the image to a separate model or switch credentials.
Pi's `read` also returns image blocks, but may resize or convert the file first.

In a local comparison using Pi 1.4.0 and the same small PNG, both tools produced
identical image bytes. Mocked Copilot Responses requests had identical image
payloads, `Copilot-Vision-Request: true`, and `X-Initiator: agent`. The adapter's
structured `detail: "original"` became `detail: "auto"` on the wire, just like
`read`. This did **not** reproduce the work account's policy behavior.

One important distinction is Code Mode output: `image(...)` emits an actual
image block; `text(...)` prints JSON/base64 as text. A successful tool call or
confident model answer alone does not establish that the provider received or
used an image.

## Follow-up: tool image versus pasted-path attachment

The supplied `/tmp/copilot-trace.jsonl` captures a different comparison: the
adapter stayed enabled throughout, but an image returned by `view_image` was
followed by a new image attached to a user message. The trace reports Pi 1.4.0
and Node v22.22.2. Both relevant requests used `gpt-5.6-sol`, the
`openai-responses` API, and the same enterprise Copilot `/responses` endpoint.

| Request                          | Image placement                                                         | `X-Initiator` | `Copilot-Vision-Request` | HTTP result |
| -------------------------------- | ----------------------------------------------------------------------- | ------------- | ------------------------ | ----------- |
| 6, after `view_image`            | `input[13].output[1]` (tool output)                                     | `agent`       | `true`                   | 200         |
| 8, after the reported path paste | Previous tool image plus `input[15].content[1]` in a new `user` message | `user`        | `true`                   | 400         |

Request 8 received its HTTP rejection about 104 ms after the request record.
There was no intervening tool call after the previous responses. This explains
why the failure looked immediate: the new image was already in the outgoing
user message; the model did not need to call an image-reading tool first.

Both image blocks used `detail: "auto"` and MIME type `image/png`, but the new
attachment was **not byte-identical** to the tool image: 72,525 bytes versus
51,772 bytes, with different SHA-256 fingerprints. Request 8 also retained the
earlier tool image, so it contained two image blocks, not one. The log does not
establish whether these were different source files or differently processed
versions of the same file. Neither request projection was truncated or marked
omitted.

The inline-reference extension does not explain this image attachment.
[`parseAtMentions` and `expandMention`](../packages/ext/inline-references/files.ts)
only expand `@` references, not bare absolute paths. Even for an image reference,
`textContentOnly` replaces image blocks with
`[Non-text content omitted from @ mention expansion.]`.
[`registerInlineReferences`](../packages/ext/inline-references/index.ts) appends
text and preserves any existing user image blocks; it does not create them.

Pi's Copilot header builder derives `X-Initiator` from the **last Pi message's
role**, not the tool name: `user` yields `user`; other roles yield `agent`.
Vision detection scans images in both user messages and tool results, including
history. This explains why request 8 switched initiator while keeping the vision
header. Stock `read` image results use the same tool-result path as `view_image`;
the adapter does not have a separate vision backend or a special header rule.

The trace proves that the new user message contained an image, but does not
record how it became attached. Do not infer automatic bare-path attachment from
this log alone. The checked Pi 1.4.0 TUI inserts pasted file paths as text; even
its clipboard-image handler writes a temporary file and inserts its path.
Explicit image blocks can instead enter through CLI startup `@image` arguments,
SDK/RPC image fields, or an input extension's transform result.

**Working hypothesis, following user clarification:** the work setup has a
separate paste-image extension. It likely reads the pasted image path and
attaches an image block to the user message before provider submission. That
would explain request 8's user image and the absence of a preceding tool call;
the last recorded tool call was `view_image`, before request 6. The extension's
name, implementation, and actual behavior have not yet been inspected. This is
a hypothesis about attachment provenance, not proof of why Copilot rejected it.

Work-side follow-up: inspect that extension's paste/input handling and image
preprocessing, then compare the same synthetic fixture with it enabled and
disabled in fresh sessions. Record the exact paste method and redacted visible
error, and compare image placement, fingerprints, and initiator headers. The
user will continue this investigation on the work setup.

**Finding:** this trace establishes a user-attachment versus tool-output
difference, including a changed initiator header. It does not establish that
the header caused the rejection, that an organization policy was bypassed, or
that the HTTP-200 response successfully interpreted the image. The tracer does
not retain response bodies or the visible Pi error. No authenticated reproduction
of the rejection has been performed locally.

The next controlled comparison should use one synthetic fixture in fresh
sessions through three paths: the reported path-paste flow (record the exact
paste method and loaded extensions), stock `read` with the adapter disabled,
and adapter `view_image`. Keep the model/account fixed,
emit actual image blocks for both tools, and record the visible result or exact
redacted error. Compare the first image-bearing request in each session so
history does not add a second image. This separates attachment handling from
the earlier `read` versus `view_image` question without changing policy headers
or credentials.

## Collect two comparable traces

Use a synthetic image, not a company screenshot. Give it an uninformative name
such as `fixture.png`, and include something the model cannot infer from the
filename or prompt: for example, a random short label and a colored shape.
Record the expected answer separately; do not include it in the prompt.

1. Use the same Pi version, pi-bites revision, working directory, Copilot
   account, exact model ID, and image file for both runs. Avoid subagents and
   unrelated requests during the experiment. Use fresh sessions, not resumed
   conversations containing earlier image descriptions.
2. Disable the adapter for the first run. Add `"codexAdapter"` to the existing
   `disable` list in `.pi/pi-bites.json` or `~/.pi/agent/pi-bites.json`, preserving
   other settings. `/bites` can also edit the extension toggles. Disable lists
   are unioned across both scopes.
3. From the pi-bites checkout, launch Pi with the tracer:

   ```bash
   pi -e ./scripts/copilot-trace.ts
   ```

   Select `github-copilot` and the intended model before submitting the test.
   The startup notification gives the log path. `/copilot-trace` shows it again.

4. Ask the model to inspect the fixture through `read` and report the label and
   shape. If `read` is nested in Code Mode, ask it to emit the result with
   `image(...)`, not `text(...)`. Check the tool is actually available; a
   disabled tool is not a provider-policy failure.
5. Note the visible answer or exact error, with sensitive details removed.
   Run `/copilot-trace stop`, then save the path as the **read trace**.
6. Exit Pi. Re-enable the adapter by removing `"codexAdapter"` from **both**
   disable lists if present. Start another fresh session with the same launch
   command, provider, model, and fixture. Choose a model supported by the
   adapter so `view_image` is available.
7. Request the same task through `view_image`. In Code Mode the image must be
   emitted, for example:

   ```javascript
   image(await tools.view_image({ path: "/absolute/path/to/fixture.png" }));
   ```

   Merely calling the tool or storing its result does not emit an image.
   Record the visible outcome, stop tracing, and keep the **adapter trace**.

Do not tell the model the expected label while checking its answer. If the
first comparison is interesting, repeat the pair with a new synthetic fixture
to rule out guesses or context leakage. Restore your original settings afterward.

Each `session_start`, including reloads, creates a new trace file. Use the file
shown for the session that actually ran the experiment. There is no start
command after `/copilot-trace stop`; restart or reload to collect another trace.

## What the extension observes

The extension taps global `fetch` after session startup. It forwards the same
input and options to the previous fetch and returns the original response. It
does not re-register providers, change authentication, modify request headers,
or consume response bodies. Re-registering Copilot was deliberately avoided
because it can change the composition of `models.json` and extension overrides.

The tap sees final HTTP headers, including Copilot's dynamic vision headers.
The ordinary `before_provider_headers` hook runs too early to show all of
those headers. The transport tap also sees HTTP rejections that may not reach
`after_provider_response`.

Only inference paths ending in `/responses`, `/chat/completions`, or `/messages`
are observed, on either a `githubcopilot.com` host or a request carrying
`Copilot-Integration-Id`. The latter covers enterprise hosts. Token/refresh
endpoints are not inspected.

### JSONL records

Each line is one JSON object. Request IDs are local counters, meaningful only
within one trace file; they are not server request IDs.

| `event`           | Meaning                                                                                                |
| ----------------- | ------------------------------------------------------------------------------------------------------ |
| `start`           | Pi/Node versions, initial provider/model/API, and active tool names.                                   |
| `model`           | A subsequent model-selection event. Check `request.body.model` for the model actually sent.            |
| `tool_call`       | Tool name from an extension event. No arguments or Code Mode script. Not a complete nested-call trace. |
| `request`         | Final endpoint without query parameters, allowlisted headers, and projected request-body structure.    |
| `response`        | HTTP status and `ok`, matched to a request by `id`. Not the model's answer.                            |
| `transport_error` | Fetch threw; includes an abort flag, not the error message.                                            |
| `trace_limit`     | The log reached its 16 MiB limit and tracing stopped.                                                  |

Request, response, and transport-error records have timestamps. A retry is
another HTTP request with another local ID. A request without a matching result
may have still been in flight when tracing stopped; do not label it successful.

`request.body.blocks` is a flattened projection of known message fields:

- `path` locates a block, such as `input[2].output[0]`.
- `role` and `type` retain recognized message/block kinds.
- `tool` retains a recognized tool-name field, never its arguments.
- `textChars` records text length, not text content.
- `containsImageDataUrl` flags text containing `data:image/`. It is **not** an
  image block and does not detect every possible textual base64 representation.
- `image` records representation, MIME type, image-file byte length after
  base64 decoding, and SHA-256 for recognized inline image data. This is not
  decoded pixel data. Remote URLs are marked but not logged or downloaded;
  unrecognized representations have no byte fingerprint.
- `detail`, when present, is the actual serialized image-detail setting.

The message layout depends on the model's API. Responses can put images inside
`function_call_output.output`; Chat Completions can use a synthetic user message
after a tool result; Anthropic can nest images inside `tool_result.content`.
A wire-format `user` role therefore does not prove the image was directly
attached by a human.

## Inspect and compare the data

These commands require `jq`. Set the paths from the two Pi sessions:

```bash
READ_TRACE=/tmp/pi-copilot-trace-READ/trace.jsonl
ADAPTER_TRACE=/tmp/pi-copilot-trace-ADAPTER/trace.jsonl
```

First inspect the request/result timeline for each file:

```bash
jq -c '
  select(.event == "request" or .event == "response" or
         .event == "transport_error" or .event == "trace_limit")
  | if .event == "request" then {
      event, id, endpoint, headers, model: .body.model,
      omitted: (.omitted // .body.omitted), truncated: .body.truncated,
      images: [.body.blocks[]? | select(.image) | {path, type, detail, image}],
      textImageDataUrls: [.body.blocks[]? | select(.containsImageDataUrl == true) | .path]
    } else . end
' "$READ_TRACE"
```

Run the same command with `"$ADAPTER_TRACE"`. Find the **first request carrying
the fixture**, then match its HTTP result by ID. Later requests may resend the
same image from conversation history; they are not independent image loads.

For a compact diff of the first observed image-bearing request in each file:

```bash
summarize_image_request() {
  jq -S -s '
    map(select(.event == "request" and any(.body.blocks[]?; .image != null)))[0]
    | if . == null then error("No observed image request; check capture and omissions first")
      else {
        endpoint, model: .body.model, headers,
        roles: [.body.blocks[]? | select(.role != null) | {path, role}],
        images: [.body.blocks[]? | select(.image) | {path, type, detail, image}]
      } end
  ' "$1"
}

umask 077
COMPARE_DIR=$(mktemp -d)
summarize_image_request "$READ_TRACE" > "$COMPARE_DIR/read.json"
summarize_image_request "$ADAPTER_TRACE" > "$COMPARE_DIR/adapter.json"
diff -u "$COMPARE_DIR/read.json" "$COMPARE_DIR/adapter.json"
```

`diff` exits with status 1 when differences exist; that is expected. If other
images were present, select the request containing the fixture's fingerprint
instead of assuming the first image-bearing request is the right one.

### What a difference means

| Observation                                                         | Interpretation / next check                                                                                                                                                   |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Different model or endpoint/API                                     | The experiment changed more than the tool. Repeat with the same route.                                                                                                        |
| Different image hashes or MIME types                                | Preprocessing changed the representation. Different bytes can still depict the same pixels; check resizing/conversion before attributing this to policy.                      |
| Different vision/initiator headers                                  | A concrete transport difference worth investigating. It does not establish why the server enforced policy differently.                                                        |
| No image blocks, but text contains an image data URL                | The result may have been printed as JSON/text rather than emitted with `image(...)`. First rule out omissions and truncation.                                                 |
| HTTP 403 or another non-2xx response                                | The request was rejected at HTTP level. Status alone does not identify an image-policy error; record Pi's visible error separately.                                           |
| HTTP 200                                                            | HTTP succeeded. The stream can still contain an error, and the answer can still be wrong. Check the visible outcome and synthetic-image answer.                               |
| Matching image metadata, route, and headers, but different outcomes | The logged differences do not explain the anomaly. Repeat controlled trials and retain the outcome notes; these summaries omit many request fields and server-side decisions. |

**Matching summaries are not proof of identical requests.** Prompt text,
credentials, most headers, tool arguments, and other request fields are omitted.
Image hashes establish encoded-byte equality, not that the model used the image
or that organization-policy enforcement was bypassed.

## Missing or incomplete capture

- Tested with Pi 1.4.0's three stock Copilot HTTP APIs using mocked responses,
  not an authenticated corporate account. Other versions need verification.
- Explicit custom fetch implementations, pre-existing clients, WebSockets, or
  later replacement of global fetch can bypass this tap.
- Custom endpoints without `Copilot-Integration-Id`, or different inference
  paths, are outside the filter.
- Non-string request bodies are forwarded but logged as
  `body.omitted: "non-string-body"`; non-JSON bodies are similarly omitted.
  The tracer does not read a `Request` object's body stream.
- Bodies above 64 MiB are not parsed. Projection stops at 2,048 blocks or depth
  16 and sets `truncated: true`. `omitted: "inspection-failed"` means inspection
  failed, not that the request lacked an image.
- The 16 MiB log limit or a write failure stops the tap and restores fetch when
  still owned. `/copilot-trace` then reports `Stopped`. A disk failure may leave
  an incomplete final line; do not treat a JSON parse error as provider behavior.

An empty trace or missing image record is **not** evidence that no image was
sent. Confirm that a matching inference request was observed and its body was
fully inspected before drawing that conclusion.

## Sharing results and cleanup

For a useful investigation report, include:

- Pi version, pi-bites revision (`jj log -r @-` or `git rev-parse HEAD`), OS,
  exact provider/model/API, and the configuration difference between runs.
- Both trace files and the relevant request IDs/HTTP statuses.
- Whether each answer correctly identified the synthetic fixture, or the exact
  visible error with sensitive details removed. The tracer does not save either.
- Any omissions, truncation, missing HTTP results, or transport overrides.

Logs use a private temporary directory (mode `0700`) and file (mode `0600`).
They exclude prompt text, scripts/arguments, raw images, authorization/cookies,
arbitrary headers, response bodies, and error-message text. They still expose
metadata: endpoint host/path, model/tool names, lengths, timing, and image hashes.
Review that metadata before sharing, and follow your organization's rules.
Do not attach company images or unredacted session exports to compensate for
the intentionally missing fields.

Stop tracing before copying a file. Keep copies outside the repository and
permission-restricted. After retaining any approved report, delete the two
`pi-copilot-trace-*` directories and the comparison directory you created. Logs
are not deleted automatically by the extension. Restart Pi without `-e` to
leave the temporary diagnostic extension unloaded.
