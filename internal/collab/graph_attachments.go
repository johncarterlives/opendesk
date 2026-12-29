package collab

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/useopendesk/opendesk/internal/email"
)

const (
	graphAttachmentSessionMinimum = 3_000_000
	// Outlook accepts ranges of up to 4 MB, uploaded in order.
	graphAttachmentChunk = 10 * 320 * 1024
)

type graphFileAttachment struct {
	Type        string `json:"@odata.type"`
	Name        string `json:"name"`
	ContentType string `json:"contentType"`
	Content     []byte `json:"contentBytes"`
	ContentID   string `json:"contentId,omitempty"`
	Inline      bool   `json:"isInline,omitempty"`
}

type graphAttachmentItem struct {
	Type        string `json:"attachmentType"`
	Name        string `json:"name"`
	Size        int    `json:"size"`
	ContentType string `json:"contentType"`
	ContentID   string `json:"contentId,omitempty"`
	Inline      bool   `json:"isInline,omitempty"`
}

type graphAttachmentSession struct {
	UploadURL string   `json:"uploadUrl"`
	Ranges    []string `json:"nextExpectedRanges"`
}

func (g *graphProvider) addDraftAttachment(ctx context.Context, draftID string, file email.OutAttachment) error {
	path := g.mailboxPath() + "/messages/" + url.PathEscape(draftID) + "/attachments"
	if len(file.Data) < graphAttachmentSessionMinimum {
		attachment := graphFileAttachment{Type: "#microsoft.graph.fileAttachment",
			Name: file.Filename, ContentType: file.ContentType, Content: file.Data,
			ContentID: file.ContentID, Inline: file.ContentID != ""}
		body, err := json.Marshal(attachment)
		if err != nil {
			return err
		}
		// Graph can echo contentBytes, which may exceed the normal JSON response limit.
		_, err = g.s.call(ctx, g.a, "Microsoft", restRequest{method: http.MethodPost,
			url: g.s.graphBase + path, body: body, contentType: "application/json",
			headers: graphHeaders, discardResponse: true})
		return err
	}

	item := graphAttachmentItem{Type: "file", Name: file.Filename, Size: len(file.Data),
		ContentType: file.ContentType, ContentID: file.ContentID, Inline: file.ContentID != ""}
	var session graphAttachmentSession
	err := g.do(ctx, http.MethodPost, path+"/createUploadSession",
		map[string]graphAttachmentItem{"AttachmentItem": item}, &session)
	if err != nil {
		return g.attachmentSessionError(err)
	}
	return g.uploadDraftAttachment(ctx, session, file.Data)
}

func (g *graphProvider) attachmentSessionError(err error) error {
	var failure *providerError
	if g.a.Config.MicrosoftDelegate != "" && (errors.Is(err, errReconnect) ||
		errors.As(err, &failure) && failure.status == http.StatusForbidden) {
		return &providerError{msg: "Microsoft did not allow a large attachment upload to this shared mailbox. " +
			"Add the file to the draft in Outlook.", permanent: true, status: http.StatusForbidden}
	}
	return err
}

// Graph supplies a preauthenticated Outlook URL. The Graph bearer token is not used
// on that host. Keep the URL out of errors and do not forward its token in redirects.
func graphAttachmentUploadURL(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err == nil && u.Scheme == "https" && u.User == nil && u.Fragment == "" &&
		(u.Port() == "" || u.Port() == "443") &&
		(strings.EqualFold(u.Hostname(), "outlook.office.com") ||
			strings.EqualFold(u.Hostname(), "outlook.office365.com")) {
		return u, nil
	}
	return nil, &providerError{msg: "Microsoft returned an invalid attachment upload URL."}
}

func (g *graphProvider) uploadDraftAttachment(ctx context.Context, session graphAttachmentSession, data []byte) error {
	u, err := graphAttachmentUploadURL(session.UploadURL)
	if err != nil {
		return err
	}
	client := *g.s.http
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	for offset := 0; offset < len(data); offset += graphAttachmentChunk {
		end := min(offset+graphAttachmentChunk, len(data))
		req, err := http.NewRequestWithContext(ctx, http.MethodPut, u.String(), bytes.NewReader(data[offset:end]))
		if err != nil {
			return &providerError{msg: "Microsoft returned an invalid attachment upload URL."}
		}
		req.Header.Set("Content-Type", "application/octet-stream")
		req.Header.Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", offset, end-1, len(data)))
		if err := g.putDraftAttachmentChunk(&client, req, end, len(data)); err != nil {
			return err
		}
	}
	return nil
}

func (g *graphProvider) putDraftAttachmentChunk(client *http.Client, req *http.Request, end, total int) error {
	resp, err := client.Do(req)
	if err != nil {
		if req.Context().Err() != nil {
			return req.Context().Err()
		}
		return errProviderUnavailable
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
		return g.attachmentSessionError(httpFailure("Microsoft", resp.StatusCode, body))
	}
	if resp.StatusCode == http.StatusCreated && end == total {
		return nil
	}
	var next graphAttachmentSession
	if resp.StatusCode == http.StatusOK && end < total &&
		json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&next) == nil &&
		len(next.Ranges) == 1 && strings.TrimSuffix(next.Ranges[0], "-") == strconv.Itoa(end) {
		return nil
	}
	return &providerError{msg: "Microsoft did not confirm the attachment upload."}
}

func (g *graphProvider) createDraftWithFiles(ctx context.Context, d draftSave) (string, string, error) {
	if d.Message == nil || len(d.Message.Attachments) == 0 {
		return g.createFromMIME(ctx, d.Raw)
	}
	// Keep reply headers, recipients and the Message-ID in MIME. Separate
	// attachment requests avoid encoding every attachment inside another Base64 layer.
	message := *d.Message
	message.Attachments = nil
	raw, err := email.BuildMIME(&message, true)
	if err != nil {
		return "", "", err
	}
	id, conversation, err := g.createFromMIME(ctx, raw)
	if err != nil {
		return "", "", err
	}
	for _, file := range d.Message.Attachments {
		if err := g.addDraftAttachment(ctx, id, file); err != nil {
			cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			cleanupErr := g.DeleteDraft(cleanup, MessageRef{RemoteID: id}, "")
			cancel()
			if cleanupErr != nil {
				g.s.log.Info("collab incomplete draft not deleted", "account_id", g.a.ID, "reason", safeError(cleanupErr))
			}
			return "", "", err
		}
	}
	return id, conversation, nil
}
