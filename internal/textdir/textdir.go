// Package textdir marks right-to-left text in HTML that leaves opendesk. The app and the
// widget find a paragraph's direction themselves; a mail client does not, so a reply in Hebrew
// or Arabic carries it.
package textdir

import (
	"bytes"
	"strings"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
	"golang.org/x/text/unicode/bidi"
)

// rtl reports whether s reads right to left: its first strongly directional character decides,
// as dir="auto" does in a browser. known is false when s has none, such as a number.
func rtl(s string) (right, known bool) {
	for _, r := range s {
		p, _ := bidi.LookupRune(r)
		switch p.Class() {
		case bidi.L:
			return false, true
		case bidi.R, bidi.AL:
			return true, true
		}
	}
	return false, false
}

func hasRTL(s string) bool {
	for _, r := range s {
		if r < 0x590 {
			continue
		}
		if p, _ := bidi.LookupRune(r); p.Class() == bidi.R || p.Class() == bidi.AL {
			return true
		}
	}
	return false
}

// Mark sets dir="rtl" on the blocks of an HTML fragment that read right to left. HTML without
// right-to-left text comes back exactly as it was, and so does the part of it whose writer
// chose a direction, a table's layout and code.
func Mark(fragment string) string {
	if !hasRTL(html.UnescapeString(fragment)) {
		return fragment
	}
	body := &html.Node{Type: html.ElementNode, Data: "body", DataAtom: atom.Body}
	nodes, err := html.ParseFragment(strings.NewReader(fragment), body)
	if err != nil {
		return fragment
	}
	for _, n := range nodes {
		body.AppendChild(n)
	}
	marked := mark(body)
	if !marked {
		return fragment
	}
	var out bytes.Buffer
	for n := body.FirstChild; n != nil; n = n.NextSibling {
		if err := html.Render(&out, n); err != nil {
			return fragment
		}
	}
	return out.String()
}

func mark(parent *html.Node) bool {
	marked := false
	for n := parent.FirstChild; n != nil; n = n.NextSibling {
		if n.Type != html.ElementNode || hasDir(n) {
			continue
		}
		switch n.DataAtom {
		case atom.P, atom.H1, atom.H2, atom.H3, atom.H4, atom.H5, atom.H6, atom.Ul, atom.Ol:
			marked = markBlock(n) || marked
		case atom.Div, atom.Blockquote, atom.Section, atom.Article, atom.Center:
			// One holding other blocks leaves the choice to each; a quote of them turns as a
			// whole when it reads right to left, so its bar is on the right side.
			if !holds(n, isBlock) || (n.DataAtom == atom.Blockquote && !holds(n, isTable)) {
				if markBlock(n) {
					marked = true
					continue
				}
			}
			marked = mark(n) || marked
		}
	}
	return marked
}

func markBlock(n *html.Node) bool {
	right, _ := rtl(text(n))
	if right {
		n.Attr = append(n.Attr, html.Attribute{Key: "dir", Val: "rtl"})
	}
	return right
}

func hasDir(n *html.Node) bool {
	for _, a := range n.Attr {
		if a.Key == "dir" {
			return true
		}
	}
	return false
}

func isTable(n *html.Node) bool { return n.DataAtom == atom.Table }

func isBlock(n *html.Node) bool {
	switch n.DataAtom {
	case atom.P, atom.H1, atom.H2, atom.H3, atom.H4, atom.H5, atom.H6, atom.Ul, atom.Ol, atom.Div, atom.Blockquote,
		atom.Section, atom.Article, atom.Center, atom.Table, atom.Pre:
		return true
	}
	return false
}

// holds reports whether an element below n is one is accepts.
func holds(n *html.Node, is func(*html.Node) bool) bool {
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		if c.Type == html.ElementNode && (is(c) || holds(c, is)) {
			return true
		}
	}
	return false
}

// text is what n says, without the parts whose writer chose a direction.
func text(n *html.Node) string {
	var b strings.Builder
	var walk func(*html.Node)
	walk = func(n *html.Node) {
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			switch {
			case c.Type == html.TextNode:
				b.WriteString(c.Data)
			case c.Type == html.ElementNode && !hasDir(c) && c.DataAtom != atom.Style && c.DataAtom != atom.Script:
				walk(c)
			}
		}
	}
	walk(n)
	return b.String()
}
