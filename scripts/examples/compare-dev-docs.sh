#!/usr/bin/env bash
# Compares docs/dev of the SDK checkouts given as arguments with the first
# one's. Prints a diff and exits 1 when they are not identical.
#
#   compare-dev-docs.sh <python checkout> <typescript checkout> <go checkout>
set -euo pipefail

[ "$#" -ge 2 ] || { echo "usage: $0 <checkout> <checkout>..." >&2; exit 2; }

for sdk in "$@"; do
  [ -d "$sdk/docs/dev" ] || { echo "::error::$sdk has no docs/dev folder."; exit 1; }
done

first=$1
shift
same=true
for sdk in "$@"; do
  if diff -ru "$first/docs/dev" "$sdk/docs/dev"; then
    echo "$first and $sdk: docs/dev is identical."
  else
    echo "::error::docs/dev differs between $first and $sdk (diff above). Copy the right version to all three SDK repositories."
    same=false
  fi
done
$same
