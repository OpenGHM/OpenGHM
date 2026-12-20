"""Every transactional email the gateway sends, built on one layout.

`_render()` is the layout: a navy OpenGHM band, a white card with a heading,
the text, one button, the link written out for clients that drop the
button, and a footer. Each email the gateway sends is a small function below
that fills it in, so a new kind of email is one more function, not a new
layout. Every value is HTML-escaped here — the name in a greeting is
whatever the user typed at registration.

The HTML is table-based with inline styles because that is what mail
clients render reliably (Outlook ignores most CSS, Gmail strips <style>).
Each email also carries a plain-text part with the same words.
"""

from __future__ import annotations

from dataclasses import dataclass
from html import escape
from typing import Literal

from app.core.config import settings

# The site's palette (web-gateway/frontend/app/globals.css): --hero,
# --hero-eyebrow, --primary, --accent-foreground.
_NAVY = "#0b2a3d"
_EYEBROW = "#9fd3e6"
_PRIMARY = "#0b6a8f"
_INK = "#10283a"
_BODY = "#33475b"
_MUTED = "#6b7c8a"
_PAGE = "#eef2f5"
_RULE = "#e3e9ee"
_FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"


@dataclass(frozen=True)
class Email:
    subject: str
    html: str
    text: str


@dataclass(frozen=True)
class _Action:
    label: str
    url: str


def _render(
    *,
    subject: str,
    preheader: str,
    heading: str,
    name: str | None,
    paragraphs: list[str],
    action: _Action | None,
    expiry: str | None,
    closing: str | None,
    automated: bool = True,
    rich: tuple[str, str] | None = None,
) -> Email:
    p_style = f"margin:0 0 16px;font-size:15px;line-height:24px;color:{_BODY};"
    # A newline inside a paragraph is a line break: an administrator's message
    # is typed, not templated.
    body = "".join(
        f'<p style="{p_style}">{escape(p).replace(chr(10), "<br>")}</p>' for p in paragraphs
    )
    if rich is not None:
        # (html, text) already sanitized by app.services.email_html: its own
        # block tags carry their styles, so it goes in as it is.
        body = rich[0]
    greeting = f'<p style="{p_style}">Hi {escape(name)},</p>\n' if name else ""
    if action:
        url = escape(action.url, quote=True)
        action_html = f"""<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 12px;">
<tr><td style="background:{_PRIMARY};border-radius:8px;">
<a href="{url}" style="display:inline-block;padding:12px 24px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px;">{escape(action.label)}</a>
</td></tr>
</table>
<p style="margin:0 0 24px;font-size:13px;line-height:20px;color:{_MUTED};">{escape(expiry or "")}</p>
<p style="margin:0 0 6px;font-size:13px;line-height:20px;color:{_MUTED};">If the button does not work, copy this link into your browser:</p>
<p style="margin:0 0 24px;font-size:13px;line-height:20px;word-break:break-all;"><a href="{url}" style="color:{_PRIMARY};">{url}</a></p>
"""
    else:
        action_html = ""
    # An administrator's message can be answered (the sender address forwards to a
    # person), so only the automatic emails say that replies are not read.
    footer_note = "This is an automated message. Replies to it are not read." if automated else ""
    footer_html = (
        f'<tr><td style="padding:20px 32px;text-align:center;font-size:12px;line-height:18px;color:{_MUTED};">\n'
        f"{escape(footer_note)}\n</td></tr>\n"
        if footer_note
        else ""
    )
    closing_html = (
        f'<hr style="border:0;border-top:1px solid {_RULE};margin:0 0 20px;">\n'
        f'<p style="margin:0;font-size:13px;line-height:20px;color:{_MUTED};">{escape(closing)}</p>\n'
        if closing
        else ""
    )

    html = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>{escape(subject)}</title>
</head>
<body style="margin:0;padding:0;background:{_PAGE};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">{escape(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:{_PAGE};">
<tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;font-family:{_FONT};">
<tr><td style="background:{_NAVY};border-radius:12px 12px 0 0;padding:20px 32px;">
<span style="font-size:20px;font-weight:700;color:#ffffff;letter-spacing:-0.2px;">OpenGHM</span>
<span style="font-size:12px;font-weight:600;color:{_EYEBROW};letter-spacing:1.2px;text-transform:uppercase;padding-left:8px;">Gateway</span>
</td></tr>
<tr><td style="background:#ffffff;border:1px solid {_RULE};border-top:0;border-radius:0 0 12px 12px;padding:32px;">
<h1 style="margin:0 0 20px;font-size:22px;line-height:30px;font-weight:700;color:{_INK};">{escape(heading)}</h1>
{greeting}{body}
{action_html}{closing_html}</td></tr>
{footer_html}</table>
</td></tr>
</table>
</body>
</html>
"""

    text = "\n\n".join(
        part
        for part in [
            f"Hi {name}," if name else None,
            *([rich[1]] if rich is not None else paragraphs),
            f"{action.label}: {action.url}" if action else None,
            expiry if action else None,
            closing,
            f"-- \n{footer_note}" if footer_note else None,
        ]
        if part
    )
    return Email(subject=subject, html=html, text=text + "\n")


def verification_email(name: str, link: str) -> Email:
    return _render(
        subject="Verify your OpenGHM email address",
        preheader="Confirm your email address to finish setting up your account.",
        heading="Verify your email address",
        name=name,
        paragraphs=[
            "Confirm that this is your email address to finish setting up "
            "your OpenGHM Gateway account.",
        ],
        action=_Action("Verify email address", link),
        expiry="This link expires in 24 hours.",
        closing="If you did not create an OpenGHM Gateway account, you can "
        "ignore this email.",
    )


def new_registration_email(
    *,
    name: str,
    email: str,
    organization: str | None,
    method: str,
    email_verified: bool,
    link: str,
) -> Email:
    """To the administrators, not to the person who registered. `method` names
    how they signed up, e.g. "a password" or "CILogon"."""
    return _render(
        subject=f"New OpenGHM registration to approve: {email}",
        preheader=f"{name} registered and cannot run simulations until you permit it.",
        heading="A new account is waiting for approval",
        name="admin",
        paragraphs=[
            f"{name} ({email}) registered with {method}.",
            f"Organization: {organization or 'not given'}. "
            f"Email address: {'verified' if email_verified else 'not verified yet'}.",
            "They can sign in and prepare snapshot drafts, but cannot run a "
            "simulation until an administrator turns on \"Can run simulations\" "
            "on their page.",
        ],
        action=_Action("Review this account", link),
        expiry="Approving spends the shared compute allocation, so check who this is first.",
        closing="You get this because ADMIN_NOTIFY_EMAIL is set on the gateway.",
    )


def link_confirmation_email(name: str, method: str, link: str) -> Email:
    """`method` names the new sign-in method, e.g. "a password sign-in"."""
    return _render(
        subject="Confirm linking a new sign-in method to your OpenGHM account",
        preheader=f"Someone tried to add {method} to your account.",
        heading="Confirm a new sign-in method",
        name=name,
        paragraphs=[
            f"Someone tried to add {method} to your OpenGHM Gateway account "
            "using this email address. If it was you, review and confirm it "
            "with the button below.",
        ],
        action=_Action("Review and confirm", link),
        expiry="This link expires in 24 hours.",
        closing="If it was not you, ignore this email. Nothing changes on "
        "your account unless the link is confirmed.",
    )


def password_reset_email(name: str, link: str, *, has_password: bool = True) -> Email:
    """An account created by CILogon has no password to reset; its email says
    "set" instead, since the person is adding a way in, not recovering one."""
    if not has_password:
        return _render(
            subject="Set a password for your OpenGHM account",
            preheader="Add a password as another way to sign in.",
            heading="Set a password",
            name=name,
            paragraphs=[
                "Someone asked to set a password for your OpenGHM Gateway "
                "account, which you sign in to without one. If it was you, "
                "choose a password with the button below. You can keep using "
                "CILogon too.",
            ],
            action=_Action("Set a password", link),
            expiry="This link expires in 1 hour.",
            closing="If you did not ask for this, you can ignore this email. "
            "Nothing changes on your account unless the link is used.",
        )
    return _render(
        subject="Reset your OpenGHM password",
        preheader="Choose a new password for your account.",
        heading="Reset your password",
        name=name,
        paragraphs=[
            "Someone asked to reset the password for your OpenGHM Gateway "
            "account. If it was you, choose a new password with the button "
            "below.",
        ],
        action=_Action("Choose a new password", link),
        expiry="This link expires in 1 hour.",
        closing="If you did not ask for this, you can ignore this email. "
        "Your password stays as it is.",
    )


Layout = Literal["branded", "plain"]


def _plain(subject: str, body_html: str, text: str, preheader: str) -> Email:
    """A message with no layout around it: the text on a white page, as a person
    would write it in their own mail client. No band, card, heading or footer."""
    html = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>{escape(subject)}</title>
</head>
<body style="margin:0;padding:16px;background:#ffffff;font-family:{_FONT};font-size:15px;line-height:24px;color:{_BODY};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">{escape(preheader)}</div>
{body_html}
</body>
</html>
"""
    return Email(subject=subject, html=html, text=text.rstrip("\n") + "\n")


def admin_message_email(subject: str, message: str, layout: Layout = "branded") -> Email:
    """A message an administrator typed in the console. In the `branded` layout
    it is the gateway's layout (the same as the account emails); `plain` sends
    only the text.

    Paragraphs are split on blank lines; a single newline stays a line break.
    There is no greeting (it goes to many people), no button and no closing.
    """
    paragraphs = [p.strip("\n") for p in message.replace("\r\n", "\n").split("\n\n")]
    paragraphs = [p for p in paragraphs if p.strip()]
    preheader = (paragraphs[0] if paragraphs else subject)[:90]
    if layout == "plain":
        p_style = f"margin:0 0 16px;font-size:15px;line-height:24px;color:{_BODY};"
        body = "".join(
            f'<p style="{p_style}">{escape(p).replace(chr(10), "<br>")}</p>' for p in paragraphs
        )
        return _plain(subject, body, "\n\n".join(paragraphs), preheader)
    return _render(
        subject=subject,
        preheader=preheader,
        heading=subject,
        name=None,
        paragraphs=paragraphs,
        action=None,
        expiry=None,
        closing=None,
        automated=False,
    )


def admin_message_email_html(subject: str, html: str, text: str, layout: Layout = "branded") -> Email:
    """A message written in the console's rich editor, in the layout asked for
    (see `admin_message_email`). `html` and `text` are what
    `app.services.email_html.sanitize` returned: the markup is allow-listed and
    carries its own styles, and `text` is the plain-text part."""
    preheader = (next((line for line in text.splitlines() if line.strip()), "") or subject)[:90]
    if layout == "plain":
        return _plain(subject, html, text, preheader)
    return _render(
        subject=subject,
        preheader=preheader,
        heading=subject,
        name=None,
        paragraphs=[],
        action=None,
        expiry=None,
        closing=None,
        automated=False,
        rich=(html, text),
    )
