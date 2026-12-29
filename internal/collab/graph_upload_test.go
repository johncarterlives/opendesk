package collab

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"testing"
)

// uploadTo sends data to a fake upload host and returns every request made with the error.
func uploadTo(t *testing.T, data []byte, answer func(*http.Request) *http.Response) ([]*http.Request, error) {
	t.Helper()
	var asked []*http.Request
	s := &service{log: slog.New(slog.DiscardHandler), http: &http.Client{Transport: attachmentTestTransport(func(req *http.Request) (*http.Response, error) {
		asked = append(asked, req)
		if req.Body != nil {
			_, _ = io.Copy(io.Discard, req.Body)
		}
		resp := answer(req)
		if resp == nil {
			return nil, fmt.Errorf("no answer from %s", req.URL)
		}
		resp.Request = req
		return resp, nil
	})}}
	g := &graphProvider{s: s, a: &accountRow{}}
	err := g.uploadDraftAttachment(context.Background(), graphAttachmentSession{UploadURL: "https://outlook.office.com/api/v2.0/upload?authtoken=fixture-secret"}, data)
	return asked, err
}

func answered(status int, header http.Header, body any) *http.Response {
	b, _ := json.Marshal(body)
	if header == nil {
		header = http.Header{}
	}
	return &http.Response{StatusCode: status, Header: header, Body: io.NopCloser(bytes.NewReader(b))}
}

// The upload goes to the address Microsoft gave and nowhere else: a redirect is a failure,
// whether it leads off Microsoft's hosts or stays on them, and no request carries the account's token.
func TestGraphAttachmentUploadStaysOnItsHost(t *testing.T) {
	data := bytes.Repeat([]byte{1}, graphAttachmentSessionMinimum)
	for _, to := range []string{"https://files.evil.example/take", "https://outlook.office365.com/elsewhere", "http://127.0.0.1/admin"} {
		for _, status := range []int{301, 302, 303, 307, 308} {
			asked, err := uploadTo(t, data, func(*http.Request) *http.Response {
				return answered(status, http.Header{"Location": {to}}, nil)
			})
			if err == nil || len(asked) != 1 || asked[0].URL.Host != "outlook.office.com" {
				t.Fatalf("%d to %s: %d requests, error %v", status, to, len(asked), err)
			}
			if asked[0].Header.Get("Authorization") != "" {
				t.Fatal("the upload carried an Authorization header")
			}
		}
	}
}

// What the upload answers decides whether the file is there; the address, which carries
// Microsoft's own token, is in no error.
func TestGraphAttachmentUploadAnswers(t *testing.T) {
	data := bytes.Repeat([]byte{1}, graphAttachmentChunk+10)
	next := func(r string) map[string]any { return map[string]any{"nextExpectedRanges": []string{r}} }
	first := func(req *http.Request) bool { return strings.HasPrefix(req.Header.Get("Content-Range"), "bytes 0-") }
	for name, c := range map[string]struct {
		answer func(*http.Request) *http.Response
		ok     bool
		asked  int
	}{
		"both parts taken": {func(req *http.Request) *http.Response {
			if first(req) {
				return answered(200, nil, next(fmt.Sprint(graphAttachmentChunk)))
			}
			return answered(201, nil, nil)
		}, true, 2},
		"an open range": {func(req *http.Request) *http.Response {
			if first(req) {
				return answered(200, nil, next(fmt.Sprintf("%d-", graphAttachmentChunk)))
			}
			return answered(201, nil, nil)
		}, true, 2},
		"part of a part taken": {func(*http.Request) *http.Response { return answered(200, nil, next("100")) }, false, 1},
		"done too early":       {func(*http.Request) *http.Response { return answered(201, nil, nil) }, false, 1},
		"never finished": {func(*http.Request) *http.Response {
			return answered(200, nil, next(fmt.Sprint(graphAttachmentChunk)))
		}, false, 2},
		"refused":     {func(*http.Request) *http.Response { return answered(403, nil, nil) }, false, 1},
		"unreachable": {func(*http.Request) *http.Response { return nil }, false, 1},
	} {
		asked, err := uploadTo(t, data, c.answer)
		if (err == nil) != c.ok || len(asked) != c.asked {
			t.Errorf("%s: %d requests, error %v", name, len(asked), err)
		}
		if err != nil && (strings.Contains(err.Error(), "fixture-secret") || strings.Contains(safeError(err), "fixture-secret")) {
			t.Errorf("%s: the error holds the upload address", name)
		}
	}
}
