"""Declarative FANBOX v2 scraper plugin for NyaGallery Go Core."""
from __future__ import annotations

import re
from typing import Any

from nyagallery_sdk import ArtworkRecord, MediaSpec, PluginContext, PostAttachment, PostRecord

_POST_ID_RE = re.compile(r"/posts/(\d+)")


def _fetch_post(ctx: PluginContext, target: str) -> dict[str, Any]:
    m = _POST_ID_RE.search(target.strip())
    if not m:
        raise ValueError(f"cannot extract FANBOX post ID from {target!r}")
    post_id = m.group(1)

    hdrs = {
        "Origin": "https://www.fanbox.cc",
        "Referer": "https://www.fanbox.cc/",
    }
    sess = str(ctx.config.get("session_id") or "").strip()
    if sess:
        hdrs["Cookie"] = sess if "FANBOXSESSID=" in sess else f"FANBOXSESSID={sess}"

    res = ctx.http.get_json(f"https://api.fanbox.cc/post.info?postId={post_id}", headers=hdrs)
    body: dict[str, Any] = res.get("body") or {}
    if not body:
        raise RuntimeError(f"FANBOX post {post_id} unavailable")

    creator_id = str(body.get("creatorId") or "")
    user_obj = body.get("user") or {}
    artist_id = str(user_obj.get("userId") or creator_id)
    artist_name = str(user_obj.get("name") or creator_id)
    title = str(body.get("title") or f"FANBOX {post_id}")
    published_at = str(body.get("publishedDatetime") or "")
    updated_at = str(body.get("updatedDatetime") or "")
    age_rating = "r18" if body.get("hasAdultContent") else "safe"
    raw_tags = [str(t) for t in (body.get("tags") or []) if str(t).strip()]
    source_url = f"https://{creator_id}.fanbox.cc/posts/{post_id}" if creator_id else target

    post_body = body.get("body") or {}
    text_parts: list[str] = []
    if isinstance(post_body.get("text"), str) and post_body["text"].strip():
        text_parts.append(post_body["text"].strip())
    for blk in post_body.get("blocks") or []:
        if isinstance(blk, dict) and blk.get("type") == "p" and blk.get("text"):
            text_parts.append(str(blk["text"]))

    media_specs: list[MediaSpec] = []
    post_atts: list[PostAttachment] = []
    images: list[dict[str, Any]] = []
    if isinstance(post_body.get("images"), list):
        images.extend(post_body["images"])
    if isinstance(post_body.get("imageMap"), dict):
        images.extend(post_body["imageMap"].values())

    for idx, img in enumerate(images):
        orig = str(img.get("originalUrl") or "")
        if not orig:
            continue
        media_specs.append(MediaSpec(
            url=orig,
            page_index=idx,
            headers=hdrs,
            width=img.get("width"),
            height=img.get("height"),
        ))
        post_atts.append(PostAttachment(
            remote_url=orig,
            thumbnail_url=str(img.get("thumbnailUrl") or ""),
            width=img.get("width"),
            height=img.get("height"),
        ))

    joined_text = "\n\n".join(text_parts).strip()
    artworks: list[ArtworkRecord] = []
    if media_specs:
        artworks.append(ArtworkRecord(
            source="fanbox",
            source_id=post_id,
            title=title,
            artist_id=artist_id,
            artist_name=artist_name,
            original_url=source_url,
            published_at=published_at,
            source_updated_at=updated_at,
            age_rating=age_rating,
            source_tags=raw_tags,
            media=media_specs,
            extra={
                "fanbox_creator_id": creator_id,
                "fee_required": body.get("feeRequired"),
                **({"source_description": joined_text} if joined_text else {}),
            },
        ))

    post = PostRecord(
        source="fanbox",
        source_id=post_id,
        author_id=artist_id,
        author_name=artist_name,
        author_handle=creator_id,
        content=joined_text or title,
        posted_at=published_at,
        source_url=source_url,
        age_rating=age_rating,
        tags=raw_tags,
        attachments=post_atts,
        metrics={"likes": int(body.get("likeCount") or 0), "comments": int(body.get("commentCount") or 0)},
    )
    return {"artworks": artworks, "posts": [post]}


def preview(ctx: PluginContext, target: str, _payload: dict[str, Any]) -> dict[str, Any]:
    return _fetch_post(ctx, target)


def scrape(ctx: PluginContext, target: str, _payload: dict[str, Any]) -> dict[str, Any]:
    return _fetch_post(ctx, target)
