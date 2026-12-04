# Usage dashboard

Open the dashboard to review token and cost statistics from saved sessions and switch to the insights view.

## Sub-features

- `usage-empty` shows an empty period before any model turns.
- `usage-populated` includes a saved session and its assistant messages.
- `usage-insights` opens a cost breakdown for the chosen period.

## How to get to it (user POV)

Submit `/usage` in the Pi editor. Use the dashboard's period controls and press `v` to switch to insights. Press `q` to close.

## Driving it with tmux

Preconditions are a fresh profile and the offline model from Launch.

- **Empty profile.** Run `keys -l '/usage'; keys Enter`. After submission, run `await_text 'Usage Statistics'; capture usage-empty`. Check for `No usage data for this period`. Close with `keys q`.
- **Saved usage.** Run `keys -l 'Record one offline turn.'; keys Enter`. Wait for the offline reply `done` and capture `usage-turn`. Copy the session JSONL from `"$run/agent/sessions"` to the evidence directory and check the two assistant messages from `native-cli-smoke/model` carry usage records. Reopen `/usage`, wait for the `native-cli-smoke` provider row, and press `keys Enter` to expand it. Capture `usage-populated` and check `1` in Sessions and `2` in Msgs on the `model` row. The fixture returns a Codemode call and a final answer with zero token counts and zero cost.
- **Insights.** Press `keys v` and confirm the `Usage Insights` title. Capture `usage-insights` and verify it reports no recorded cost for the zero-cost model. Press `keys q` to return to the editor.

## Gotchas

- Run the empty-state check before the model turn. The dashboard reads persisted usage for the selected period, so a previous run can change this case when using a shared profile.
- Wait for the dashboard title. Opening `/usage` starts an asynchronous loader.
- To verify nonzero token or cost arithmetic, use a provider fixture with known nonzero usage and compare the dashboard values to the saved turn. The bundled fixture covers empty and populated rows and the zero-cost insights state.
