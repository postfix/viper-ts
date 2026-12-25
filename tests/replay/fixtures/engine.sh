#!/bin/bash
# Stands for Podman or Docker. $STATE is a folder of one test.
# With $STATE/output a run prints that file; without it a run never ends.
# $STATE/slow-start: the container of a run starts only when $STATE/go is there.
# $STATE/never-starts: the container of a run does not start.
# $STATE/rm-kills: a removal also ends the client, as it does with a real container.
# $STATE/dies-when-seen: the client fails without output once the container was said to run and $STATE/go
# is there.
# $STATE/removals: a line for each removal that was asked for.
# $STATE/inspects: a line for each time the state of the container was asked for.
case $1 in
  image)
    # As when the program is killed before it has an answer.
    if [[ -f $STATE/killed-inspect ]]; then kill -KILL $$; fi
    # An answer that does not come before the test says so.
    if [[ -f $STATE/slow-inspect ]]; then until [[ -f $STATE/go ]]; do sleep 0.05; done; fi
    ;;
  inspect)
    echo >> "$STATE/inspects"
    if [[ -f $STATE/started ]]; then echo running; else echo created; fi
    ;;
  run)
    printf '%s\n' "$@" > "$STATE/arguments"
    if [[ -f $STATE/slow-start ]]; then until [[ -f $STATE/go ]]; do sleep 0.05; done; fi
    # "running" is reported from the file "started" on, so for a run that never ends it is
    # written last: a removal that follows finds the client and the line of the run.
    start() { if [[ ! -f $STATE/never-starts ]]; then : > "$STATE/started"; fi; }
    if [[ -f $STATE/dies-when-seen ]]; then
      start
      # Until the test says that the caller has taken the answer "running".
      until [[ -f $STATE/go ]]; do sleep 0.05; done
      exit 1
    fi
    if [[ -f $STATE/output ]]; then
      start
      cat > /dev/null
      exec cat "$STATE/output"
    fi
    for argument in "$@"; do
      [[ $argument == --name=* ]] && name=${argument#--name=}
    done
    echo $$ > "$STATE/client"
    echo "run $name" >> "$STATE/log"
    start
    exec sleep 600
    ;;
  rm)
    echo rm >> "$STATE/removals"
    [[ -f $STATE/client ]] || exit 0
    client=stopped
    kill -0 "$(cat "$STATE/client")" 2>/dev/null && client=running
    # A removal takes a while. An exit that did not wait would cut it off before its line.
    sleep 1
    echo "$* client=$client" >> "$STATE/log"
    if [[ -f $STATE/rm-kills && $client == running ]]; then kill -KILL "$(cat "$STATE/client")"; fi
    ;;
esac
