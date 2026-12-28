package hd

import (
	"bytes"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/renderer/html"

	"github.com/useopendesk/opendesk/internal/httpx"
)

var noteMarkdown = goldmark.New(goldmark.WithRendererOptions(html.WithHardWraps()))

// NoteHTML converts Markdown to the same input as the rich editor. Both formats
// go through SanitizeRich at the normal comment or ticket write boundary.
func NoteHTML(body string, markdown *string) (string, error) {
	if markdown == nil {
		return body, nil
	}
	if body != "" {
		return "", httpx.Validation("Provide either body_html or body_markdown.")
	}
	var out bytes.Buffer
	if err := noteMarkdown.Convert([]byte(*markdown), &out); err != nil {
		return "", httpx.Wrap(err)
	}
	return out.String(), nil
}
