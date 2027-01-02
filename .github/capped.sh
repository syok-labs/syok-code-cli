#!/usr/bin/env bash
# capped.sh <usd> <command...>: runs the command; stops it once the estimates written by Syok Code add up to <usd>.
CAP="$1"; shift
export TMPDIR="$(mktemp -d)"
export SYOK_USAGE_LOG=1   # so every call is written down and counted
spent() { find "$TMPDIR" "$HOME/.syok" -path '*spend*' -name '*.txt' -exec cat {} + 2>/dev/null | awk '{s+=$1} END {printf "%.4f", s+0}'; }
high=0
set -m   # the command gets a process group of its own (also on a Mac, which has no setsid)
"$@" & P=$!
while kill -0 $P 2>/dev/null; do
  s="$(spent)"; high="$(awk -v a="$s" -v b="$high" 'BEGIN{print (a>b)?a:b}')"
  if awk -v a="$high" -v c="$CAP" 'BEGIN{exit !(a>=c)}'; then echo "MONEY STOP: about \$$high of \$$CAP"; kill -TERM -- -$P; sleep 3; kill -KILL -- -$P 2>/dev/null; echo "TOTAL SPENT (estimate): \$$high"; exit 99; fi
  sleep 3
done
wait $P; code=$?; s="$(spent)"; echo "TOTAL SPENT (estimate): \$$s (highest seen \$$high)"; exit $code
