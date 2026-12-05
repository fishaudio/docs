// Copied next to a Go example by the examples runner, not part of it. It
// writes each error answer (4xx and 5xx) from the Fish
// Audio API to $EXAMPLES_HTTP_LOG, so that an example which prints an API
// error instead of returning it does not count as passing. The SDK's default
// client uses http.DefaultTransport. It also refuses a request that would
// change or delete the shared voice the examples use.
package main

import (
	"fmt"
	"net/http"
	"os"
	"strings"
)

type examplesHTTPLog struct{ next http.RoundTripper }

func (t examplesHTTPLog) RoundTrip(req *http.Request) (*http.Response, error) {
	// The shared voice the examples speak with is never changed or deleted.
	if req.Method != http.MethodGet && req.Method != http.MethodPost {
		for _, v := range strings.Split(os.Getenv("EXAMPLES_PROTECTED_VOICES"), ",") {
			if v != "" && strings.Contains(req.URL.Path, "/model/"+v) {
				return nil, fmt.Errorf("the examples check refused %s %s: it would change a shared voice", req.Method, req.URL.Path)
			}
		}
	}
	res, err := t.next.RoundTrip(req)
	if err == nil && res.StatusCode >= 400 &&
		strings.HasSuffix(req.URL.Host, "api.fish.audio") {
		if f, ferr := os.OpenFile(os.Getenv("EXAMPLES_HTTP_LOG"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644); ferr == nil {
			fmt.Fprintf(f, "%d %s %s\n", res.StatusCode, req.Method, req.URL.Path)
			f.Close()
		}
	}
	return res, err
}

func init() {
	if os.Getenv("EXAMPLES_HTTP_LOG") != "" {
		http.DefaultTransport = examplesHTTPLog{http.DefaultTransport}
	}
}
