"""Declarative X / Twitter v2 scraper plugin for NyaGallery Go Core."""
from __future__ import annotations

import re
from typing import Any

from nyagallery_sdk import ArtworkRecord, MediaSpec, PluginContext, PostAttachment, PostRecord

_STATUS_RE = re.compile(r"(?:x|twitter)\.com/([^/]+)/status/(\d+)")
_HASHTAG_RE = re.compile(r"#([^\s#]+)")


def _extract_target(target: str) -> tuple[str, str]:
    m = _STATUS_RE.search(target.strip())
    if not m:
        raise ValueError(f"cannot parse X status URL from {target!r}")
    return m.group(1), m.group(2)


def _fetch_status(ctx: PluginContext, target: str) -> dict[str, Any]:
    handle, tweet_id = _extract_target(target)
    api_host = str(ctx.config.get("api_host") or "https://api.fxtwitter.com").rstrip("/")
    data = ctx.http.get_json(f"{api_host}/{handle}/status/{tweet_id}")
    tweet = data.get("tweet") or {}
    if not tweet:
        raise RuntimeError(data.get("message") or f"tweet {tweet_id} not found")

    author = tweet.get("author") or {}
    author_id = str(author.get("id") or "")
    author_name = str(author.get("name") or handle)
    author_handle = str(author.get("screen_name") or handle)
    text = str(tweet.get("text") or "")
    hashtags = _HASHTAG_RE.findall(text)
    sensitive = bool(tweet.get("possibly_sensitive"))
    rating = "r18" if sensitive else "safe"
    posted_at = str(tweet.get("created_at") or "")
    source_url = str(tweet.get("url") or f"https://x.com/{author_handle}/status/{tweet_id}")

    media_obj = tweet.get("media") or {}
    photos = media_obj.get("photos") or []
    media_specs: list[MediaSpec] = []
    post_atts: list[PostAttachment] = []
    for idx, photo in enumerate(photos):
        img_url = str(photo.get("url") or "")
        if not img_url:
            continue
        orig_url = f"{img_url}?name=orig" if "pbs.twimg.com" in img_url and "name=" not in img_url else img_url
        media_specs.append(MediaSpec(
            url=orig_url,
            page_index=idx,
            width=photo.get("width"),
            height=photo.get("height"),
        ))
        post_atts.append(PostAttachment(
            remote_url=orig_url,
            width=photo.get("width"),
            height=photo.get("height"),
            description=str(photo.get("altText") or ""),
            is_sensitive=sensitive,
        ))

    artworks: list[ArtworkRecord] = []
    if media_specs:
        artworks.append(ArtworkRecord(
            source="x",
            source_id=tweet_id,
            title=(text.splitlines()[0][:80] if text.strip() else f"X {tweet_id}"),
            artist_id=author_id or author_handle,
            artist_name=author_name,
            original_url=source_url,
            published_at=posted_at,
            age_rating=rating,
            source_tags=hashtags,
            media=media_specs,
            extra={
                "x_handle": author_handle,
                **({"source_description": text.strip()} if text.strip() else {}),
            },
        ))

    post = PostRecord(
        source="x",
        source_id=tweet_id,
        author_id=author_id,
        author_name=author_name,
        author_handle=author_handle,
        author_avatar_url=str(author.get("avatar_url") or ""),
        content=text,
        posted_at=posted_at,
        source_url=source_url,
        language=str(tweet.get("lang") or ""),
        age_rating=rating,
        tags=hashtags,
        attachments=post_atts,
        metrics={
            "likes": int(tweet.get("likes") or 0),
            "reposts": int(tweet.get("retweets") or 0),
            "replies": int(tweet.get("replies") or 0),
        },
    )
    return {"artworks": artworks, "posts": [post]}


def preview(ctx: PluginContext, target: str, _payload: dict[str, Any]) -> dict[str, Any]:
    return _fetch_status(ctx, target)


def scrape(ctx: PluginContext, target: str, _payload: dict[str, Any]) -> dict[str, Any]:
    return _fetch_status(ctx, target)
