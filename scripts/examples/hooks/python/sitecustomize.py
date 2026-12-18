# On PYTHONPATH while a Python example runs. It writes each error answer (4xx and
# 5xx) from the Fish Audio API to $EXAMPLES_HTTP_LOG, so that an
# example which catches and prints an API error, or reads an error body as
# data, does not count as passing. Covers httpx (the SDK), httpx2 (the openai
# package) and requests.
import os

_log = os.environ.get("EXAMPLES_HTTP_LOG")


def _note(status, method, url):
    if not _log or status < 400:
        return
    url = str(url)
    if not url.startswith("https://api.fish.audio/"):
        return
    path = "/" + url.split("/", 3)[3].split("?")[0]
    with open(_log, "a") as f:
        f.write(f"{status} {method} {path}\n")


_protected = [v for v in os.environ.get("EXAMPLES_PROTECTED_VOICES", "").split(",") if v]


def _guard(method, url):
    # The shared voice the examples speak with is never changed or deleted.
    if method.upper() not in ("GET", "POST") and any(
        f"/model/{v}" in str(url) for v in _protected
    ):
        raise RuntimeError(
            f"The examples check refused {method} {url}: it would change a shared voice."
        )


def _wrap_httpx(mod):
    _send = mod.Client.send
    _asend = mod.AsyncClient.send

    def send(self, request, *a, **k):
        _guard(request.method, request.url)
        r = _send(self, request, *a, **k)
        _note(r.status_code, request.method, request.url)
        return r

    async def asend(self, request, *a, **k):
        _guard(request.method, request.url)
        r = await _asend(self, request, *a, **k)
        _note(r.status_code, request.method, request.url)
        return r

    mod.Client.send = send
    mod.AsyncClient.send = asend


if _log:
    # httpx2: the client of the openai package (3.x).
    for _name in ("httpx", "httpx2"):
        try:
            _wrap_httpx(__import__(_name))
        except ImportError:
            pass
    try:
        import requests

        _rsend = requests.Session.send

        def rsend(self, request, *a, **k):
            _guard(request.method, request.url)
            r = _rsend(self, request, *a, **k)
            _note(r.status_code, request.method, request.url)
            return r

        requests.Session.send = rsend
    except ImportError:
        pass
