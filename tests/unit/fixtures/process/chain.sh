#!/bin/sh
# Usage: chain.sh <stop file> <log>. One process at a time: each link starts the next one and
# ends. It goes on while <stop file> exists, and adds a line to <log> at each link.
[ -e "$1" ] || exit 0
echo >>"$2"
sh "$0" "$1" "$2" </dev/null >/dev/null 2>&1 &
