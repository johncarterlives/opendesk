package collab

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/mail"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/useopendesk/opendesk/internal/email"
)

type attachmentTestTransport func(*http.Request) (*http.Response, error)

func (f attachmentTestTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func TestGraphDraftAttachmentUploads(t *testing.T) {
	for _, shared := range []bool{false, true} {
		name := "personal"
		if shared {
			name = "delegated"
		}
		t.Run(name, func(t *testing.T) {
			w := newWorld(t)
			g := newFakeGraph(t)
			a := g.account(w, shared, VisibilityPrivate, Audience{})
			provider := &graphProvider{s: w.s, a: a}
			small := email.OutAttachment{Filename: "inline.png", ContentType: "image/png",
				ContentID: "preview", Data: bytes.Repeat([]byte{0x7d}, 800_000)}
			medium := email.OutAttachment{Filename: "invoice.pdf", ContentType: "application/pdf",
				Data: bytes.Repeat([]byte{0x31}, 2_800_000)}
			large := email.OutAttachment{Filename: "statement.pdf", ContentType: "application/pdf",
				Data: bytes.Repeat([]byte{0x52}, 5_600_000)}
			message := email.OutMessage{From: mail.Address{Address: a.Email}, To: []string{"frank@example.com"},
				Subject: "Re: Order", MessageID: "<draft@example.com>", InReplyTo: "<order@example.com>",
				References: []string{"<order@example.com>"}, HTML: "<p>Reply <img src=\"cid:preview\"></p>"}
			var mu sync.Mutex
			var direct []string
			var received int
			var sessions int
			base := provider.mailboxPath() + "/messages/"
			server := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, req *http.Request) {
				if req.URL.Path == "/fixture-upload" {
					mu.Lock()
					defer mu.Unlock()
					if shared || req.Method != http.MethodPut || req.Header.Get("Authorization") != "" ||
						req.URL.Query().Get("token") != "fixture" {
						t.Errorf("unexpected upload request")
						rw.WriteHeader(400)
						return
					}
					part, err := io.ReadAll(req.Body)
					end := min(received+graphAttachmentChunk, len(large.Data))
					if err != nil || len(part) != end-received || !bytes.Equal(part, large.Data[received:end]) ||
						req.Header.Get("Content-Range") != fmt.Sprintf("bytes %d-%d/%d", received, end-1, len(large.Data)) {
						t.Errorf("incorrect chunk at %d: %s (%d bytes)", received, req.Header.Get("Content-Range"), len(part))
						rw.WriteHeader(400)
						return
					}
					received = end
					if received == len(large.Data) {
						rw.WriteHeader(http.StatusCreated)
					} else {
						_ = json.NewEncoder(rw).Encode(graphAttachmentSession{Ranges: []string{strconv.Itoa(received)}})
					}
					return
				}
				if req.Method != http.MethodPost || !strings.Contains(req.URL.Path, "/attachments") {
					g.ServeHTTP(rw, req)
					return
				}
				mu.Lock()
				defer mu.Unlock()
				if !strings.HasPrefix(req.URL.Path, base) || !strings.HasPrefix(req.Header.Get("Authorization"), "Bearer ") {
					t.Errorf("attachment request did not target the authenticated mailbox")
					rw.WriteHeader(400)
					return
				}
				if strings.HasSuffix(req.URL.Path, "/createUploadSession") {
					sessions++
					var upload map[string]graphAttachmentItem
					if err := json.NewDecoder(req.Body).Decode(&upload); err != nil ||
						upload["AttachmentItem"].Size != len(large.Data) || upload["AttachmentItem"].Name != large.Filename {
						t.Errorf("unexpected upload session metadata")
						rw.WriteHeader(400)
						return
					}
					if shared {
						rw.WriteHeader(http.StatusForbidden)
						_, _ = io.WriteString(rw, `{"error":{"code":"ErrorAccessDenied"}}`)
						return
					}
					rw.WriteHeader(http.StatusCreated)
					_ = json.NewEncoder(rw).Encode(graphAttachmentSession{UploadURL: "https://outlook.office.com/fixture-upload?token=fixture"})
					return
				}
				var attachment graphFileAttachment
				if err := json.NewDecoder(req.Body).Decode(&attachment); err != nil {
					t.Errorf("bad direct upload: %v", err)
					rw.WriteHeader(400)
					return
				}
				want := medium
				if attachment.Name == small.Filename {
					want = small
				}
				if attachment.Type != "#microsoft.graph.fileAttachment" || attachment.Name != want.Filename ||
					attachment.ContentType != want.ContentType || attachment.ContentID != want.ContentID ||
					attachment.Inline != (want.ContentID != "") || !bytes.Equal(attachment.Content, want.Data) {
					t.Errorf("incorrect direct attachment: %s", attachment.Name)
				}
				direct = append(direct, attachment.Name)
				// The larger file's representation exceeds the normal 1 MiB response cap.
				rw.WriteHeader(http.StatusCreated)
				_ = json.NewEncoder(rw).Encode(attachment)
			}))
			t.Cleanup(server.Close)
			endpoint, err := url.Parse(server.URL)
			if err != nil {
				t.Fatal(err)
			}
			w.s.graphBase = server.URL
			w.s.http.Transport = attachmentTestTransport(func(req *http.Request) (*http.Response, error) {
				if req.URL.Hostname() == "outlook.office.com" {
					req = req.Clone(req.Context())
					req.URL.Scheme, req.URL.Host = endpoint.Scheme, endpoint.Host
				}
				return http.DefaultTransport.RoundTrip(req)
			})
			save := func(existing *MessageRef) (draftRef, error) {
				t.Helper()
				raw, err := email.BuildMIME(&message, true)
				if err != nil {
					t.Fatal(err)
				}
				if len(message.Attachments) > 0 && base64.StdEncoding.EncodedLen(len(raw)) <= graphMaxRequest {
					t.Fatal("test mail should exceed the old Graph MIME request limit")
				}
				return provider.SaveDraft(w.ctx, draftSave{Raw: raw, Message: &message, Existing: existing,
					Fields: &draftFields{Files: len(message.Attachments) > 0}})
			}
			original, err := save(nil)
			if err != nil {
				t.Fatal(err)
			}
			message.Attachments = []email.OutAttachment{small, medium}
			if !shared {
				message.Attachments = append(message.Attachments, large)
			}
			revised, err := save(&MessageRef{RemoteID: original.RemoteID})
			if err != nil || revised.RemoteID == original.RemoteID {
				t.Fatalf("revised draft: %+v, %v", revised, err)
			}
			wantDeleted := []string{original.RemoteID}
			if shared {
				message.Attachments = []email.OutAttachment{large}
				if _, err := save(&MessageRef{RemoteID: revised.RemoteID}); err == nil ||
					!strings.Contains(safeError(err), "shared mailbox") {
					t.Fatalf("delegated upload refusal: %v", err)
				}
				wantDeleted = append(wantDeleted, "d3")
			}
			mu.Lock()
			defer mu.Unlock()
			if !slices.Equal(direct, []string{small.Filename, medium.Filename}) || sessions != 1 ||
				(!shared && received != len(large.Data)) {
				t.Fatalf("direct files %v, sessions %d, received %d bytes", direct, sessions, received)
			}
			g.mu.Lock()
			defer g.mu.Unlock()
			if !slices.Equal(g.cats.deleted, wantDeleted) || len(g.sentIDs) != 0 {
				t.Fatalf("deleted=%v, sent=%v", g.cats.deleted, g.sentIDs)
			}
			parsed, err := email.ParseMail([]byte(g.drafts[1]))
			if err != nil || parsed.InReplyTo != "<order@example.com>" || len(parsed.Parts) != 0 ||
				!strings.Contains(parsed.HTML, "cid:preview") {
				t.Fatalf("MIME draft did not preserve the reply and inline reference: %v", err)
			}
		})
	}
}

func TestGraphAttachmentUploadURL(t *testing.T) {
	if _, err := graphAttachmentUploadURL("https://outlook.office.com/upload?token=fixture"); err != nil {
		t.Fatal(err)
	}
	for _, invalid := range []string{
		"http://outlook.office.com/upload",
		"https://outlook.office.com.evil.example/upload",
		"https://outlook.office.com@other.example/upload",
		"https://outlook.office365.com:444/upload",
	} {
		if _, err := graphAttachmentUploadURL(invalid); err == nil {
			t.Errorf("accepted an invalid upload URL")
		}
	}
}
