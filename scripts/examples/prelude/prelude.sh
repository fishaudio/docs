# Prelude for a shell example: stop at the first failing command, and make an
# HTTP error fail curl (unless the example already says how to fail) instead
# of saving the error body as the output.
set -eo pipefail
curl() {
  # -f also inside a cluster of short options, such as -fsS, but not inside
  # the value of one that takes an argument (-ooutput.flac).
  local a i c
  for a in "$@"; do
    case "$a" in
      --fail | --fail-with-body) command curl --silent --show-error "$@"; return ;;
      --*) ;;
      -?*)
        for ((i = 1; i < ${#a}; i++)); do
          c=${a:i:1}
          [ "$c" = f ] && { command curl --silent --show-error "$@"; return; }
          case "$c" in [AbcCdDeEFHKmorTuUwxXyYz]) break ;; esac
        done ;;
    esac
  done
  command curl --fail-with-body --silent --show-error "$@"
}

# ---- example ----
