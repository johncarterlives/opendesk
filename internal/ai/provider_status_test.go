package ai

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

// A refused request keeps its HTTP status, still matches the errors features check, and
// never carries the provider's body.
func TestProviderErrorsKeepStatus(t *testing.T) {
	for _, tc := range []struct {
		status int
		body   string
		is     []error
	}{
		{http.StatusBadRequest, `{"error":{"message":"customer text","code":"unsupported_parameter"}}`, []error{ErrUnavailable}},
		{http.StatusUnauthorized, `{"error":{"message":"customer text"}}`, []error{ErrUnavailable, ErrKeyRejected}},
		{http.StatusTooManyRequests, `{"error":{"message":"customer text","code":"insufficient_quota"}}`, []error{ErrUnavailable, ErrNoFunds}},
	} {
		ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(tc.status)
			_, _ = io.WriteString(w, tc.body)
		}))
		_, err := NewOpenAI(ts.URL, "k").Complete(context.Background(), Request{Model: "gpt-4.1-mini", MaxTokens: 10, Messages: []Message{UserText("x")}})
		ts.Close()
		for _, want := range tc.is {
			if !errors.Is(err, want) {
				t.Fatalf("%d: %v is not %v", tc.status, err, want)
			}
		}
		if msg := errString(err); !strings.HasSuffix(msg, "(status "+strconv.Itoa(tc.status)+")") {
			t.Fatalf("%d: %q", tc.status, msg)
		}
		if strings.Contains(errString(err), "customer text") {
			t.Fatalf("%d: body in error", tc.status)
		}
	}
	if got := statusError(http.StatusBadRequest).Error(); got != "ai provider unavailable (status 400)" {
		t.Fatalf("%q", got)
	}
}
