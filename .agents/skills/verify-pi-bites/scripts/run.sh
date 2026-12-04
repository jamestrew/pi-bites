#!/usr/bin/env bash
set -euo pipefail

if (($# < 2)); then
  echo "Usage: $0 launch RUN EVIDENCE | doctor RUN | cleanup RUN" >&2
  exit 2
fi

action=$1
run=$2
if [[ ! $run =~ ^/tmp/pvb\.[[:alnum:]]{6}$ || ! -d $run || -L $run || ! -O $run ]]; then
  echo "Expected a run directory from mktemp -d /tmp/pvb.XXXXXX" >&2
  exit 2
fi

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../../.." && pwd -P)
tmux_run=(tmux -S "$run/tmux")
target="verify:0.0"

case $action in
  launch)
    evidence=${3:?Specify an evidence directory}
    if [[ ! -d $evidence || $evidence != /* || $evidence == "$run" || $evidence == "$run/"* ]]; then
      echo "Evidence needs an existing absolute path outside the run directory" >&2
      exit 2
    fi
    if [[ -n $(ls -A -- "$run") ]]; then
      echo "Expected an empty run directory" >&2
      exit 2
    fi

    umask 077
    mkdir -- "$run/agent" "$run/project" "$run/tmp"
    printf '{"disable":["sessionTracker","notifications"]}\n' > "$run/agent/pi-bites.json"
    printf '{"theme":"dark","quietStartup":true}\n' > "$run/agent/settings.json"
    printf '%s\n' 'VERIFY_FILE_BODY' > "$run/project/context.txt"
    printf '%s\n' 'VERIFY_PROMPT_BODY' > "$run/project/verify-prompt.md"
    printf '%s\n' '---' 'name: verify-skill' 'description: Fixture for verifying skill references.' '---' 'VERIFY_SKILL_BODY' > "$run/project/SKILL.md"

    pi="$repo/node_modules/.bin/pi"
    if [[ ! -x $pi ]]; then
      echo "Install the locked dependencies from the repository root with bun install --frozen-lockfile" >&2
      exit 1
    fi
    expected=$(bun -e 'console.log((await Bun.file(process.argv[1]).json()).devDependencies["@earendil-works/pi-coding-agent"])' "$repo/package.json")
    version=$(cd "$run/project" && PI_CODING_AGENT_DIR="$run/agent" "$pi" --version)
    if [[ $version != "$expected" ]]; then
      printf 'Pi executable reported %s. The repo pins %s.\n' "$version" "$expected" >&2
      exit 1
    fi
    args=(
      --offline --no-approve --no-mcp -nc -ns -np -ne
      -e builtin:codemode -e builtin:tool-search -e "$repo/packages/ext/index.ts"
      -e "$repo/scripts/native-codemode-cli-smoke.ts" --provider native-cli-smoke --model model
      --skill "$run/project/SKILL.md" --prompt-template "$run/project/verify-prompt.md"
    )
    {
      printf 'Pi version %s\n' "$version"
      printf 'Project %s\nProfile %s\n' "$run/project" "$run/agent"
      printf 'Command:'
      printf ' %q' "$pi" "${args[@]}"
      printf '\n'
    } > "$evidence/launch.txt"

    # Use multiple command arguments so tmux starts Pi directly.
    "${tmux_run[@]}" -f /dev/null new-session -d -x 124 -y 64 -s verify \
      -c "$run/project" -e "PI_CODING_AGENT_DIR=$run/agent" -e "TMPDIR=$run/tmp" \
      -- "$pi" "${args[@]}"
    "${tmux_run[@]}" set-option -p -t "$target" remain-on-exit on
    ;;
  doctor)
    live=$("${tmux_run[@]}" display-message -p -t "$target" '#{pane_dead}')
    [[ $live == 0 ]] || { echo "Pi pane exited" >&2; exit 1; }
    frame=$("${tmux_run[@]}" capture-pane -p -t "$target")
    [[ $frame == *native-cli-smoke/model* ]] || {
      printf '%s\n' "$frame" >&2
      echo "Pi is not showing the selected offline model in its footer" >&2
      exit 1
    }
    "${tmux_run[@]}" display-message -p -t "$target" 'Pi pane #{pane_pid} in #{pane_current_path}'
    printf 'Selected fixture model native-cli-smoke/model\n'
    ;;
  cleanup)
    if [[ -S $run/tmux ]]; then
      "${tmux_run[@]}" kill-server
    fi
    # Pi may finish writing its Node compile cache just after tmux closes the pane.
    for attempt in {1..10}; do
      if rm -rf -- "$run" 2>/dev/null; then exit 0; fi
      sleep 0.1
    done
    rm -rf -- "$run"
    ;;
  *)
    printf 'Unknown action: %s\n' "$action" >&2
    exit 2
    ;;
esac
