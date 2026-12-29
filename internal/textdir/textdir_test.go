package textdir

import "testing"

func TestMark(t *testing.T) {
	for name, c := range map[string][2]string{
		"left to right is untouched":       {`<p>Hi<br/>Dana &amp; co</p>`, `<p>Hi<br/>Dana &amp; co</p>`},
		"hebrew":                           {`<p>שלום דנה</p>`, `<p dir="rtl">שלום דנה</p>`},
		"arabic":                           {`<h2>مرحبا</h2>`, `<h2 dir="rtl">مرحبا</h2>`},
		"hebrew as entities":               {`<p>&#1513;&#1500;&#1493;&#1501;</p>`, `<p dir="rtl">שלום</p>`},
		"each paragraph by itself":         {`<p>שלום</p><p>Hello</p>`, `<p dir="rtl">שלום</p><p>Hello</p>`},
		"a number or mark first":           {`<p>1. (שלום)</p>`, `<p dir="rtl">1. (שלום)</p>`},
		"english first with hebrew inside": {`<p>Hi שלום</p>`, `<p>Hi שלום</p>`},
		"a list turns as a whole":          {`<ul><li><p>אחד</p></li><li><p>Two</p></li></ul>`, `<ul dir="rtl"><li><p>אחד</p></li><li><p>Two</p></li></ul>`},
		"bold first":                       {`<p><strong>שלום</strong> Dana</p>`, `<p dir="rtl"><strong>שלום</strong> Dana</p>`},
		"a chosen direction stays":         {`<div dir="ltr"><p>שלום</p></div>`, `<div dir="ltr"><p>שלום</p></div>`},
		"a div of text":                    {`<div>שלום</div>`, `<div dir="rtl">שלום</div>`},
		"a div of blocks":                  {`<div><p>Hi</p><p>שלום</p></div>`, `<div><p>Hi</p><p dir="rtl">שלום</p></div>`},
		"a quote":                          {`<blockquote><p>שלום</p></blockquote>`, `<blockquote dir="rtl"><p>שלום</p></blockquote>`},
		"a table keeps its columns":        {`<table><tbody><tr><td>שלום</td></tr></tbody></table>`, `<table><tbody><tr><td>שלום</td></tr></tbody></table>`},
		"a quoted table too":               {`<blockquote><table><tbody><tr><td>שלום</td></tr></tbody></table></blockquote>`, `<blockquote><table><tbody><tr><td>שלום</td></tr></tbody></table></blockquote>`},
		"code":                             {`<pre>שלום</pre>`, `<pre>שלום</pre>`},
		"empty":                            {``, ``},
	} {
		if got := Mark(c[0]); got != c[1] {
			t.Errorf("%s:\n got %s\nwant %s", name, got, c[1])
		}
	}
}
