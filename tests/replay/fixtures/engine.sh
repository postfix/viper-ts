#!/bin/bash
# Stands for Podman or Docker. $STATE is a folder of one test.
# With $STATE/output a run prints that file; without it a run never ends.
case $1 in
  image)
    # As when the program is killed before it has an answer.
    if [[ -f $STATE/killed-inspect ]]; then kill -KILL $$; fi
    ;;
  run)
    printf '%s\n' "$@" > "$STATE/arguments"
    if [[ -f $STATE/output ]]; then
      cat > /dev/null
      exec cat "$STATE/output"
    fi
    for argument in "$@"; do
      [[ $argument == --name=* ]] && name=${argument#--name=}
    done
    echo $$ > "$STATE/client"
    echo "run $name" >> "$STATE/log"
    exec sleep 600
    ;;
  rm)
    [[ -f $STATE/client ]] || exit 0
    client=stopped
    kill -0 "$(cat "$STATE/client")" 2>/dev/null && client=running
    # A removal takes a while. An exit that did not wait would cut it off before its line.
    sleep 1
    echo "$* client=$client" >> "$STATE/log"
    ;;
esac
