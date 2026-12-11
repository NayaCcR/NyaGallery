"""Declarative Misskey v2 scraper plugin for NyaGallery Go Core."""
from __future__ import annotations

import re
from typing import Any

from nyagallery_sdk import ArtworkRecord, MediaSpec, PluginContext, PostAttachment, PostRecord

_NOTE_RE = re.compile(r"^https?://([^/]+)/notes/([A-Za-z0-9]+)")


def _fetch_note(ctx: PluginContext, target: str) -> dict[str, Any]:
    m = _NOTE_RE.match(target.strip())
    if m:
        host, note_id = m.group(1), m.group(2)
    else:
        host = str(ctx.config.get("default_host") or "misskey.io").strip()
        note_id = target.strip()

    body: dict[str, Any] = {"noteId": note_id}
    token = str(ctx.config.get("api_token") or "").strip()
    if token:
        body["i"] = token

    note = ctx.http.post_json(f"https://{host}/api/notes/show", body)
    if not isinstance(note, dict) or not note.get("id"):
        raise RuntimeError(f"Misskey note {note_id} not found on {host}")

    user = note.get("user") or {}
    author_id = str(user.get("id") or "")
    author_handle = str(user.get("username") or "")
    author_name = str(user.get("name") or author_handle)
    text = str(note.get("text") or "")
    cw = str(note.get("cw") or "")
    created_at = str(note.get("createdAt") or "")
    tags = [str(t) for t in (note.get("tags") or []) if str(t).strip()]
    source_url = f"https://{host}/notes/{note_id}"

    files = note.get("files") or []
    any_sensitive = any(bool(f.get("isSensitive")) for f in files)
    age_rating = "r18" if any_sensitive else "safe"

    media_specs: list[MediaSpec] = []
    post_atts: list[PostAttachment] = []
    for idx, f in enumerate(files):
        f_url = str(f.get("url") or "")
        if not f_url:
            continue
        props = f.get("properties") or {}
        media_specs.append(MediaSpec(
            url=f_url,
            filename=str(f.get("name") or ""),
            page_index=idx,
            width=props.get("width"),
            height=props.get("height"),
            mime_type=str(f.get("type") or ""),
        ))
        post_atts.append(PostAttachment(
            remote_url=f_url,
            thumbnail_url=str(f.get("thumbnailUrl") or ""),
            mime_type=str(f.get("type") or ""),
            width=props.get("width"),
            height=props.get("height"),
            description=str(f.get("comment") or ""),
            is_sensitive=bool(f.get("isSensitive")),
        ))

    artworks: list[ArtworkRecord] = []
    if media_specs:
        artworks.append(ArtworkRecord(
            source="misskey",
            source_id=note_id,
            title=(text.splitlines()[0][:80] if text.strip() else f"Misskey {note_id}"),
            artist_id=author_id or author_handle,
            artist_name=author_name,
            original_url=source_url,
            published_at=created_at,
            age_rating=age_rating,
            source_tags=tags,
            media=media_specs,
            extra={
                "misskey_host": host,
                "misskey_handle": author_handle,
                **({"source_description": text.strip()} if text.strip() else {}),
                **({"content_warning": cw.strip()} if cw.strip() else {}),
            },
        ))

    post = PostRecord(
        source="misskey",
        source_id=note_id,
        author_id=author_id,
        author_name=author_name,
        author_handle=f"{author_handle}@{host}" if author_handle else "",
        author_avatar_url=str(user.get("avatarUrl") or ""),
        content=text,
        content_warning=cw,
        posted_at=created_at,
        source_url=source_url,
        age_rating=age_rating,
        tags=tags,
        attachments=post_atts,
        metrics={
            "renotes": int(note.get("renoteCount") or 0),
            "replies": int(note.get("repliesCount") or 0),
        },
    )
    return {"artworks": artworks, "posts": [post]}


def preview(ctx: PluginContext, target: str, _payload: dict[str, Any]) -> dict[str, Any]:
    return _fetch_note(ctx, target)


def scrape(ctx: PluginContext, target: str, _payload: dict[str, Any]) -> dict[str, Any]:
    return _fetch_note(ctx, target)
