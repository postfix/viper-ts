#!/bin/sh
# Usage: link.sh <folder>. A link of a chain that goes on only when it is told to: it writes its process
# ID to <folder>/at, waits for a line in <folder>/go, starts the next link and ends.
echo $$ >"$1/at"
read -r go <"$1/go"
[ "$go" = on ] && sh "$0" "$1" </dev/null >/dev/null 2>&1 &
