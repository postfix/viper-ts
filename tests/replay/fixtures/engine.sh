#!/bin/bash
# Stands for Podman in the signal tests. Its calls go to $STATE/log.
case $1 in
  run)
    for argument in "$@"; do
      [[ $argument == --name=* ]] && name=${argument#--name=}
    done
    echo $$ > "$STATE/client"
    echo "run $name" >> "$STATE/log"
    exec sleep 600
    ;;
  *)
    client=stopped
    kill -0 "$(cat "$STATE/client")" 2>/dev/null && client=running
    # A removal takes a while. An exit that did not wait would cut it off before its line.
    sleep 1
    echo "$* client=$client" >> "$STATE/log"
    ;;
esac
