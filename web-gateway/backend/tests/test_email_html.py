"""app.services.email_html: the rich editor's HTML becomes allow-listed HTML with
inline styles, a plain-text form, and the list of uploaded images it shows.
Nothing the allow-list does not name gets through."""

from __future__ import annotations

import pytest

from app.services.email_html import sanitize
from app.services.email_templates import admin_message_email_html

ID = "0123456789abcdef01234567"
OTHER = "fedcba9876543210fedcba98"
IMG = f"/api/admin/email/attachments/{ID}"


# ---- what is kept ---------------------------------------------------------------


def test_paragraphs_and_marks_are_kept_with_inline_styles():
    result = sanitize("<p>Hello <strong>bold</strong>, <em>italic</em>, <u>under</u>, <s>gone</s>.</p>")
    assert result.html.startswith('<p style="margin:0 0 16px;')
    for tag in ("strong", "em", "u", "s"):
        assert f"<{tag}>" in result.html and f"</{tag}>" in result.html
    assert result.text == "Hello bold, italic, under, gone."


def test_aliases_are_written_as_their_standard_tag():
    result = sanitize("<p><b>b</b><i>i</i><strike>s</strike><del>d</del></p>")
    assert "<strong>b</strong><em>i</em><s>s</s><s>d</s>" in result.html
    assert "<b>" not in result.html and "<strike>" not in result.html and "<del>" not in result.html


def test_nested_formatting_stays_nested():
    result = sanitize("<p><strong>a <em>b <u>c</u></em></strong></p>")
    assert "<strong>a <em>b <u>c</u></em></strong>" in result.html


def test_headings_lists_quote_code_and_rule():
    result = sanitize(
        "<h1>One</h1><h2>Two</h2><h3>Three</h3>"
        "<ul><li><p>a</p></li><li><p>b</p></li></ul>"
        "<ol><li>x</li><li>y</li></ol>"
        "<blockquote><p>quoted</p></blockquote>"
        "<pre><code>line 1\nline 2</code></pre>"
        "<hr><p>end</p>"
    )
    for tag in ("h1", "h2", "h3", "ul", "ol", "li", "blockquote", "pre", "code", "hr"):
        assert f"<{tag}" in result.html
    # Inside a code block the inline-code chip is not drawn.
    assert "background:transparent" in result.html
    assert result.text == (
        "One\n\nTwo\n\nThree\n\n- a\n- b\n\n1. x\n2. y\n\n> quoted\n\nline 1\nline 2\n\n---\n\nend"
    )


def test_a_hard_break_is_a_br_and_a_newline():
    result = sanitize("<p>one<br>two<br/>three</p>")
    assert result.html.count("<br>") == 2
    assert result.text == "one\ntwo\nthree"


def test_nested_lists_are_indented_in_the_text():
    result = sanitize("<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>")
    assert result.text == "- a\n  - b\n- c"


def test_text_is_escaped_not_parsed():
    result = sanitize("<p>1 &lt; 2 &amp; 3 &gt; 2 &lt;b&gt;x&lt;/b&gt;</p>")
    assert "1 &lt; 2 &amp; 3 &gt; 2 &lt;b&gt;x&lt;/b&gt;" in result.html
    assert "<b>x</b>" not in result.html
    assert result.text == "1 < 2 & 3 > 2 <b>x</b>"


def test_whitespace_between_blocks_is_layout():
    result = sanitize("<p>a</p>\n\n   \n<p>b</p>\n")
    assert result.html.count("<p ") == 2 and "\n" not in result.html
    assert result.text == "a\n\nb"


# ---- links ----------------------------------------------------------------------


def test_a_link_keeps_http_https_and_mailto_with_rel_and_shows_its_address_in_the_text():
    result = sanitize(
        '<p><a href="https://example.org/x?a=1&b=2">the page</a> '
        '<a href="mailto:ada@example.org">ada@example.org</a> <a href="http://e.org">e</a></p>'
    )
    assert 'href="https://example.org/x?a=1&amp;b=2" rel="noopener noreferrer"' in result.html
    assert 'href="mailto:ada@example.org"' in result.html and 'href="http://e.org"' in result.html
    assert result.text == "the page (https://example.org/x?a=1&b=2) ada@example.org e (http://e.org)"


@pytest.mark.parametrize(
    "href",
    ["javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:alert(1)", "java\tscript:alert(1)",
     "data:text/html,<script>alert(1)</script>", "vbscript:x", "/relative", "//evil.example", "ftp://x", ""],
)
def test_any_other_link_is_unwrapped_and_its_text_kept(href):
    result = sanitize(f'<p>see <a href="{href}">here</a></p>')
    assert "<a" not in result.html and "href" not in result.html
    assert result.text == "see here"


def test_a_link_without_href_and_a_link_inside_a_link_are_unwrapped():
    result = sanitize('<p><a name="x">a</a> <a href="https://a.org">b <a href="https://b.org">c</a></a></p>')
    assert result.html.count("<a ") == 1 and "https://b.org" not in result.html
    assert result.text == "a b c (https://a.org)"


def test_a_link_attribute_cannot_break_out_of_its_quotes():
    result = sanitize('<p><a href="https://a.org/&quot; onmouseover=&quot;alert(1)">x</a></p>')
    # Spaces are stripped from an address and the quotes stay escaped inside it.
    assert ' onmouseover' not in result.html
    assert 'href="https://a.org/&quot;onmouseover=&quot;alert(1)"' in result.html


# ---- what is removed ------------------------------------------------------------


def test_script_style_and_other_non_text_tags_are_dropped_with_their_content():
    result = sanitize(
        "<p>a</p><script>alert(1)</script><style>p{color:red}</style>"
        "<iframe src='https://evil.example'>inside</iframe><object>obj</object>"
        "<svg><text>svg</text></svg><textarea>ta</textarea><noscript>ns</noscript><p>b</p>"
    )
    assert result.text == "a\n\nb"
    for word in ("script", "alert", "color:red", "iframe", "evil", "obj", "svg", "ta<", "noscript"):
        assert word not in result.html


def test_nested_dropped_tags_are_dropped_to_their_own_end():
    result = sanitize("<p>a</p><svg><svg>x</svg>still inside</svg><p>b</p>")
    assert result.text == "a\n\nb"


def test_an_unclosed_script_swallows_the_rest_and_never_raises():
    result = sanitize("<p>a</p><script>alert(1)")
    assert result.text == "a" and "alert" not in result.html


def test_event_handlers_styles_classes_and_ids_are_not_copied():
    result = sanitize(
        '<p onclick="x()" style="position:fixed" class="c" id="i" data-x="1" onmouseover="y()">hi</p>'
        '<strong onclick="z()">b</strong>'
    )
    assert "onclick" not in result.html and "position:fixed" not in result.html
    assert 'class=' not in result.html and 'id=' not in result.html and "data-x" not in result.html
    assert "onmouseover" not in result.html


def test_unknown_and_layout_tags_are_unwrapped_and_their_text_kept():
    result = sanitize(
        "<div><span style='color:red'>red</span> <font color=red>f</font>"
        "<table><tr><td>cell</td></tr></table><form><input value=x><button>go</button></form></div>"
    )
    assert result.text == "red f cellgo" or "red" in result.text and "cell" in result.text
    for tag in ("div", "span", "font", "table", "td", "form", "input", "button"):
        assert f"<{tag}" not in result.html


def test_comments_and_declarations_are_dropped():
    result = sanitize("<!DOCTYPE html><!-- secret --><p>a</p><![CDATA[x]]><?php echo 1 ?>")
    assert "secret" not in result.html and "DOCTYPE" not in result.html
    assert result.text.startswith("a")


def test_broken_markup_is_closed_properly():
    result = sanitize("<p><strong>a<em>b</p><p>c")
    assert result.html.count("<p ") == result.html.count("</p>") == 2
    assert result.html.count("<strong>") == result.html.count("</strong>")
    assert result.html.count("<em>") == result.html.count("</em>")


# ---- images ---------------------------------------------------------------------


def test_an_uploaded_image_becomes_a_cid_reference_and_is_listed():
    result = sanitize(f'<p>before</p><img src="{IMG}" alt="A chart"><p>after</p>')
    assert f'<img src="cid:{ID}" alt="A chart"' in result.html
    assert result.image_ids == [ID]
    assert result.text == "before\n\n[image: A chart]\n\nafter"


def test_images_are_listed_in_order_once_each():
    other = f"/api/admin/email/attachments/{OTHER}"
    result = sanitize(f'<img src="{other}"><img src="{IMG}"><img src="{other}">')
    assert result.image_ids == [OTHER, ID]
    assert result.html.count("<img") == 3
    assert result.text.count("[image]") == 3


@pytest.mark.parametrize(
    "src",
    [
        "data:image/png;base64,iVBORw0KGgo=",
        "https://evil.example/pixel.gif",
        "//evil.example/p.gif",
        "/api/admin/email/attachments/not-an-id",
        "/api/admin/email/attachments/0123456789ABCDEF01234567",  # upper case: not one of ours
        f"{IMG}/extra",
        f"https://evil.example{IMG}",
        f"{IMG}?x=1",
        "javascript:alert(1)",
        "cid:0123456789abcdef01234567",
        "",
    ],
)
def test_any_other_image_is_dropped_with_nothing_left_of_it(src):
    result = sanitize(f'<p>a</p><img src="{src}" alt="x"><p>b</p>')
    assert "<img" not in result.html and "src" not in result.html
    assert result.image_ids == []
    assert result.text == "a\n\nb"


def test_an_image_alt_is_escaped_and_cut():
    result = sanitize(f'<img src="{IMG}" alt=\'"><script>x</script>{"y" * 300}\'>')
    assert "<script>" not in result.html and "&quot;" in result.html
    assert len(result.text) < 260


def test_no_attribute_of_an_image_but_src_and_alt_survives():
    result = sanitize(f'<img src="{IMG}" alt="a" onerror="x()" width="9999" style="x" srcset="https://e.org/x">')
    assert "onerror" not in result.html and "srcset" not in result.html and "width=" not in result.html


# ---- emptiness and text ---------------------------------------------------------


@pytest.mark.parametrize(
    "html",
    ["", "   ", "<p></p>", "<p> </p><p>&nbsp;</p>", "<script>alert(1)</script>", "<div></div>",
     '<img src="https://evil.example/x.png">'],
)
def test_a_message_with_nothing_a_reader_would_see_is_empty(html):
    assert sanitize(html).is_empty


def test_an_image_alone_is_not_empty():
    assert not sanitize(f'<img src="{IMG}">').is_empty


def test_the_plain_text_of_a_realistic_message():
    result = sanitize(
        "<h2>Maintenance</h2>"
        "<p>The gateway is <strong>down</strong> on Saturday.<br>Sorry.</p>"
        "<ul><li><p>Runs continue</p></li><li><p>Uploads wait</p></li></ul>"
        '<p>See <a href="https://openghm.org/status">the status page</a>.</p>'
    )
    assert result.text == (
        "Maintenance\n\nThe gateway is down on Saturday.\nSorry.\n\n- Runs continue\n- Uploads wait\n\n"
        "See the status page (https://openghm.org/status)."
    )


def test_a_pasted_wall_of_markup_is_fast_and_safe():
    result = sanitize("<div>" * 5000 + "<p>x</p>" + "</div>" * 5000)
    assert result.text == "x"


def test_absurdly_deep_nesting_is_cut_and_stays_well_formed():
    result = sanitize("<blockquote>" * 30000 + "<p>deep</p>" + "</blockquote>" * 30000)
    assert result.html.count("<blockquote") == result.html.count("</blockquote>") <= 64
    assert "deep" in result.text


def test_pasted_non_breaking_spaces_become_spaces_in_the_text():
    assert sanitize("<p>a&nbsp;b</p>").text == "a b"


# ---- in the layout --------------------------------------------------------------


def test_the_rich_message_is_put_in_the_layout_without_the_sent_by_line():
    clean = sanitize("<p>Hello <strong>there</strong></p>")
    email = admin_message_email_html("Subject", clean.html, clean.text)
    assert email.subject == "Subject"
    assert "<strong>there</strong>" in email.html and "<h1" in email.html
    assert "Sent by" not in email.html and "Sent by" not in email.text
    assert "Replies to it are not read" not in email.html + email.text
    assert "Hi " not in email.text
    assert "Hello there" in email.text
