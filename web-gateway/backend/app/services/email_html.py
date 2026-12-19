"""Turn the HTML an administrator wrote in the Email page's rich editor into the
HTML and plain text that go into a mail.

The editor's output is not trusted: it is whatever a browser produced from a
paste or from typing, and the page that holds it can be reached by a script in
the world's clipboard. So nothing is passed through. `sanitize` reads the markup
with the standard library's parser and writes out only what the allow-list below
names, each tag with the inline styles a mail client needs (Gmail drops <style>,
Outlook ignores most CSS) and with no attribute but the few that are checked:
`href` of a link (http, https, mailto) and `src`/`alt` of an image. Everything
else is unwrapped, so its text survives, except tags whose content is not text
(script, style, iframe, ...) which are dropped whole.

An image is only ever one of the files uploaded for the message: its `src` must
be the path the editor shows it from, `/api/admin/email/attachments/<id>`, and is
rewritten to `cid:<id>`, the address mail clients resolve to the attached file.
A `data:` URI, a remote address or any other path is dropped, so a message can
neither carry a tracking pixel nor reach a host the administrator did not
choose.

No dependency beyond the standard library.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from html import escape
from html.parser import HTMLParser

from app.services.email_templates import _BODY, _INK, _PRIMARY, _RULE

# Where the editor shows an uploaded file from (the admin API's attachment route,
# reached through the frontend's proxy of the same path).
IMAGE_PATH = re.compile(r"^/api/admin/email/attachments/([0-9a-f]{24})$")

_MONO = "Menlo, Consolas, 'Liberation Mono', monospace"
_TEXT = f"font-size:15px;line-height:24px;color:{_BODY};"

# Tag -> inline style. The keys are what is written out; `_ALIASES` maps what may
# be read onto them.
_STYLES = {
    "p": f"margin:0 0 16px;{_TEXT}",
    "h1": f"margin:0 0 16px;font-size:22px;line-height:30px;font-weight:700;color:{_INK};",
    "h2": f"margin:0 0 14px;font-size:19px;line-height:28px;font-weight:700;color:{_INK};",
    "h3": f"margin:0 0 12px;font-size:16px;line-height:24px;font-weight:600;color:{_INK};",
    "ul": f"margin:0 0 16px;padding-left:24px;{_TEXT}",
    "ol": f"margin:0 0 16px;padding-left:24px;{_TEXT}",
    "li": "margin:0 0 4px;",
    "blockquote": f"margin:0 0 16px;padding:8px 16px;border-left:4px solid {_PRIMARY};background:#f4f7f9;{_TEXT}",
    "pre": (
        f"margin:0 0 16px;padding:12px 16px;background:#0b2a3d;color:#e6f1f7;border-radius:8px;"
        f"font-family:{_MONO};font-size:13px;line-height:20px;white-space:pre-wrap;"
    ),
    "code": f"font-family:{_MONO};font-size:0.9em;background:#eef2f5;padding:1px 4px;border-radius:4px;",
    "hr": f"border:0;border-top:1px solid {_RULE};margin:20px 0;",
    "a": f"color:{_PRIMARY};text-decoration:underline;",
    "img": "max-width:100%;height:auto;display:block;border:0;margin:0 0 16px;",
}
_PRE_CODE_STYLE = "font-family:inherit;font-size:inherit;background:transparent;padding:0;color:inherit;"
_LI_PARAGRAPH_STYLE = f"margin:0 0 4px;{_TEXT}"

_ALIASES = {"b": "strong", "i": "em", "strike": "s", "del": "s"}
_INLINE = {"strong", "em", "u", "s", "code", "a"}
_BLOCKS = {"p", "h1", "h2", "h3", "ul", "ol", "li", "blockquote", "pre"}
_VOID = {"br", "hr", "img"}
_ALLOWED = _INLINE | _BLOCKS | _VOID
# Tags whose content is not text anyone should read in a mail: dropped with it.
_DROP_CONTENT = {
    "script", "style", "iframe", "object", "template", "noscript", "svg", "math", "head",
    "title", "textarea", "select", "option", "applet", "audio", "video", "canvas", "frameset",
}
_SAFE_SCHEMES = ("http://", "https://", "mailto:")
_ALT_MAX = 200
# Markup nested deeper than any message is is unwrapped, so a hostile paste cannot
# make the stack, and the time to scan it, grow without bound.
_MAX_DEPTH = 64
_WS = re.compile(r"\s+")


@dataclass(frozen=True)
class Sanitized:
    html: str
    text: str
    # The ids of the uploaded files the message shows, in order, each once.
    image_ids: list[str] = field(default_factory=list)

    @property
    def is_empty(self) -> bool:
        """Nothing a reader would see: no text and no image."""
        return not self.text.strip() and not self.image_ids


def _safe_href(raw: str | None) -> str | None:
    href = re.sub(r"[\x00-\x20\x7f]", "", raw or "")
    if not href.lower().startswith(_SAFE_SCHEMES):
        return None
    return href[:2000]


class _Sanitizer(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.out: list[str] = []
        self.stack: list[str] = []  # output tags open, innermost last
        self.images: list[str] = []
        # Plain text, built beside the HTML.
        self.text: list[str] = []
        self._pending_breaks = 0
        self._pending_prefix = ""
        self._lists: list[list[int] | None] = []  # None: bullets; [n]: next number
        self._quote = 0
        self._link_href: str | None = None
        self._link_text_at = 0
        self._skip: str | None = None
        self._skip_depth = 0
        self._after_block = True

    # -- plain text -------------------------------------------------------------

    def _break(self, n: int) -> None:
        self._pending_breaks = max(self._pending_breaks, n)

    def _write(self, data: str) -> None:
        if not data:
            return
        if self.text and self._pending_breaks:
            self.text.append("\n" * self._pending_breaks)
        self._pending_breaks = 0
        at_line_start = not self.text or self.text[-1].endswith("\n")
        if at_line_start:
            if self._quote:
                self.text.append("> " * self._quote)
            if self._pending_prefix:
                self.text.append(self._pending_prefix)
        self._pending_prefix = ""
        self.text.append(data)

    # -- HTML -------------------------------------------------------------------

    def _in(self, tag: str) -> bool:
        return tag in self.stack

    def _open(self, tag: str, extra: str = "") -> None:
        style = _STYLES.get(tag)
        if tag == "p" and self._in("li"):
            style = _LI_PARAGRAPH_STYLE
        elif tag == "code" and self._in("pre"):
            style = _PRE_CODE_STYLE
        self.out.append(f'<{tag}{extra} style="{style}">' if style else f"<{tag}{extra}>")
        self.stack.append(tag)

    def _close(self, tag: str) -> None:
        # Close what is open inside it, so the output is always well nested.
        if tag not in self.stack:
            return
        while self.stack:
            top = self.stack.pop()
            self.out.append(f"</{top}>")
            self._text_close(top)
            if top == tag:
                break

    def _text_close(self, tag: str) -> None:
        if tag == "a":
            href, self._link_href = self._link_href, None
            if href:
                shown = "".join(self.text[self._link_text_at :]).strip()
                bare = href[len("mailto:") :] if href.lower().startswith("mailto:") else href
                if shown not in (href, bare):
                    self._write(f" ({href})")
        elif tag in ("ul", "ol"):
            self._lists.pop()
            self._break(1 if self._lists else 2)
        elif tag == "li":
            self._pending_prefix = ""
            self._break(1)
        elif tag == "blockquote":
            self._quote -= 1
            self._break(2)
        elif tag in ("p", "h1", "h2", "h3", "pre"):
            self._break(1 if self._lists else 2)

    # -- parser events ----------------------------------------------------------

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag = tag.lower()
        if self._skip:
            if tag == self._skip:
                self._skip_depth += 1
            return
        if tag in _DROP_CONTENT:
            self._skip, self._skip_depth = tag, 1
            return
        tag = _ALIASES.get(tag, tag)
        if tag not in _ALLOWED or (tag not in _VOID and len(self.stack) >= _MAX_DEPTH):
            return
        attributes = {k.lower(): v for k, v in attrs}

        if tag == "br":
            self.out.append("<br>")
            self._pending_breaks = 0
            self._write("\n")
            self._after_block = False
            return
        if tag == "hr":
            self.out.append(f'<hr style="{_STYLES["hr"]}">')
            self._break(2)
            self._write("---")
            self._break(2)
            self._after_block = True
            return
        if tag == "img":
            self._image(attributes)
            return
        if tag == "a":
            href = _safe_href(attributes.get("href"))
            if href is None or self._in("a"):
                return  # unwrapped: its text stays
            self._link_href = href
            self._link_text_at = len(self.text)
            self._open("a", f' href="{escape(href, quote=True)}" rel="noopener noreferrer"')
            return

        if tag in _BLOCKS:
            self._after_block = True
        if tag in ("ul", "ol"):
            self._break(1 if self._lists else 2)
            self._lists.append(None if tag == "ul" else [1])
        elif tag == "li":
            if not self._lists:
                self._lists.append(None)  # a stray item is a bullet
            self._break(1)
            counter = self._lists[-1]
            indent = "  " * (len(self._lists) - 1)
            if counter is None:
                self._pending_prefix = f"{indent}- "
            else:
                self._pending_prefix = f"{indent}{counter[0]}. "
                counter[0] += 1
        elif tag == "blockquote":
            self._break(2)
            self._quote += 1
        elif tag in ("p", "h1", "h2", "h3", "pre"):
            self._break(1 if self._lists else 2)
        self._open(tag)

    def handle_endtag(self, tag: str) -> None:
        tag = tag.lower()
        if self._skip:
            if tag == self._skip:
                self._skip_depth -= 1
                if self._skip_depth == 0:
                    self._skip = None
            return
        tag = _ALIASES.get(tag, tag)
        if tag in _VOID or tag not in _ALLOWED:
            return
        self._close(tag)
        if tag in _BLOCKS:
            self._after_block = True

    def handle_data(self, data: str) -> None:
        if self._skip:
            return
        if self._in("pre"):
            self.out.append(escape(data, quote=False))
            self._write(data)
            self._after_block = False
            return
        collapsed = _WS.sub(" ", data)
        if not collapsed.strip():
            # Spaces between blocks are layout, not text.
            if self._after_block or not collapsed:
                return
        elif self._after_block:
            collapsed = collapsed.lstrip()
        self.out.append(escape(collapsed, quote=False))
        self._write(collapsed.replace("\xa0", " "))
        self._after_block = False

    def _image(self, attributes: dict[str, str | None]) -> None:
        match = IMAGE_PATH.match((attributes.get("src") or "").strip())
        if not match:
            return
        image_id = match.group(1)
        if image_id not in self.images:
            self.images.append(image_id)
        alt = _WS.sub(" ", attributes.get("alt") or "").strip()[:_ALT_MAX]
        self.out.append(
            f'<img src="cid:{image_id}" alt="{escape(alt, quote=True)}" style="{_STYLES["img"]}">'
        )
        self._break(2 if not self._lists else 1)
        self._write(f"[image: {alt}]" if alt else "[image]")
        self._break(2 if not self._lists else 1)
        self._after_block = True

    def finish(self) -> Sanitized:
        self.close()
        while self.stack:
            self._close(self.stack[-1])
        text = "".join(self.text)
        text = re.sub(r"[ \t]+\n", "\n", text)
        text = re.sub(r"\n{3,}", "\n\n", text).strip()
        return Sanitized(html="".join(self.out).strip(), text=text, image_ids=self.images)


def sanitize(html: str) -> Sanitized:
    """The allow-listed HTML of `html`, its plain-text form, and the uploaded
    images it shows. Never raises on odd markup: what the parser cannot read is
    treated as text."""
    parser = _Sanitizer()
    parser.feed(html)
    return parser.finish()
