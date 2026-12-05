# Prelude for a shell example: stop at the first failing command, and make an
# HTTP error fail curl (unless the example already says how to fail) instead
# of saving the error body as the output.
set -eo pipefail
curl() {
  case " $* " in
    *" --fail "* | *" -f "* | *" --fail-with-body "*) command curl --silent --show-error "$@" ;;
    *) command curl --fail-with-body --silent --show-error "$@" ;;
  esac
}

# ---- example ----
