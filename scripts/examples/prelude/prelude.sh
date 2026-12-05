# Prelude for a shell example: stop at the first failing command, and make an
# HTTP error fail curl (unless the example already says how to fail) instead
# of saving the error body as the output.
set -eo pipefail
curl() {
  # -f also inside a cluster of short options, such as -fsS.
  local a
  for a in "$@"; do
    case "$a" in
      --fail | --fail-with-body | -f* | -[!-]*f*) command curl --silent --show-error "$@"; return ;;
    esac
  done
  command curl --fail-with-body --silent --show-error "$@"
}

# ---- example ----
