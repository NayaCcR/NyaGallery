"""Declarative Pixiv v2 scraper plugin for NyaGallery Go Core."""
from __future__ import annotations

import html as _html
import re
from typing import Any

from nyagallery_sdk import ArtworkRecord, MediaSpec, PluginContext, SourceTag

_PID_RE = re.compile(r"(?:artworks/|illust_id=|pixiv:|^)(\d{5,})")
_HTML_BR_RE = re.compile(r"<br\s*/?>", re.IGNORECASE)
_HTML_TAG_RE = re.compile(r"<[^>]+>")
_PIXIV_HEADERS = {"Referer": "https://www.pixiv.net/"}


def _clean_pixiv_caption(raw: str) -> str:
    text = str(raw or "").strip()
    if not text:
        return ""
    text = _HTML_BR_RE.sub("\n", text)
    text = _HTML_TAG_RE.sub("", text)
    return _html.unescape(text).strip()


def _extract_pid(target: str) -> str:
    m = _PID_RE.search(target.strip())
    if not m:
        raise ValueError(f"cannot extract Pixiv artwork ID from {target!r}")
    return m.group(1)


def _pixiv_headers(ctx: PluginContext) -> dict[str, str]:
    hdrs = dict(_PIXIV_HEADERS)
    sess = str(ctx.config.get("phpsessid") or "").strip()
    if sess:
        hdrs["Cookie"] = sess if "PHPSESSID=" in sess else f"PHPSESSID={sess}"
    return hdrs


def _fetch_artwork(ctx: PluginContext, target: str) -> ArtworkRecord:
    pid = _extract_pid(target)
    lang = str(ctx.config.get("lang") or "zh")
    hdrs = _pixiv_headers(ctx)

    info_res = ctx.http.get_json(f"https://www.pixiv.net/ajax/illust/{pid}?lang={lang}", headers=hdrs)
    if info_res.get("error"):
        raise RuntimeError(info_res.get("message") or f"Pixiv API returned error for {pid}")
    body: dict[str, Any] = info_res.get("body") or {}

    illust_type = int(body.get("illustType") or 0)
    source_type = {0: "illustration", 1: "manga", 2: "ugoira"}.get(illust_type, "illustration")
    x_restrict = int(body.get("xRestrict") or 0)
    age_rating = {0: "safe", 1: "r18", 2: "r18g"}.get(x_restrict, "safe")
    ai_type = int(body.get("aiType") or 0)
    is_ai = True if ai_type == 2 else None

    raw_tags: list[str] = []
    tag_details: list[SourceTag] = []
    for item in (body.get("tags") or {}).get("tags") or []:
        name = str(item.get("tag") or "").strip()
        if not name:
            continue
        raw_tags.append(name)
        trans_map = item.get("translation") or {}
        translated = str(trans_map.get("en") or trans_map.get("zh") or "").strip()
        tag_details.append(SourceTag(name=name, translated_name=translated, locale="en-US" if translated else ""))

    # Optionally enrich missing translations via cross-language Go WASM service
    try:
        svc = ctx.call_service("service:tag-translate", {"tags": raw_tags})
        if isinstance(svc, dict) and isinstance(svc.get("translations"), dict):
            tr_map = svc["translations"]
            for td in tag_details:
                if not td.translated_name and td.name in tr_map:
                    td.translated_name = str(tr_map[td.name])
                    td.locale = str(svc.get("locale") or "zh-CN")
    except Exception:
        pass

    media: list[MediaSpec] = []
    extra: dict[str, Any] = {"pixiv_illust_type": illust_type}
    source_desc = _clean_pixiv_caption(body.get("description") or body.get("illustComment") or "")
    if source_desc:
        extra["source_description"] = source_desc
    is_animated = source_type == "ugoira"

    if source_type == "ugoira":
        meta_res = ctx.http.get_json(f"https://www.pixiv.net/ajax/illust/{pid}/ugoira_meta?lang={lang}", headers=hdrs)
        meta_body = meta_res.get("body") or {}
        zip_url = str(meta_body.get("originalSrc") or meta_body.get("src") or "")
        if zip_url:
            media.append(MediaSpec(
                url=zip_url,
                filename=f"{pid}.ugoira.zip",
                headers=_PIXIV_HEADERS,
                mime_type="application/zip",
                is_animated=True,
            ))
        if meta_body.get("frames"):
            extra["ugoira_frames"] = meta_body["frames"]
    else:
        pages_res = ctx.http.get_json(f"https://www.pixiv.net/ajax/illust/{pid}/pages?lang={lang}", headers=hdrs)
        pages = pages_res.get("body") or []
        for idx, page in enumerate(pages):
            orig = str((page.get("urls") or {}).get("original") or "")
            if not orig:
                continue
            media.append(MediaSpec(
                url=orig,
                page_index=idx,
                headers=_PIXIV_HEADERS,
                width=page.get("width"),
                height=page.get("height"),
            ))

    return ArtworkRecord(
        source="pixiv",
        source_id=pid,
        title=str(body.get("illustTitle") or body.get("title") or pid),
        artist_id=str(body.get("userId") or ""),
        artist_name=str(body.get("userName") or ""),
        original_url=f"https://www.pixiv.net/artworks/{pid}",
        published_at=str(body.get("createDate") or ""),
        source_updated_at=str(body.get("uploadDate") or ""),
        source_type=source_type,
        age_rating=age_rating,
        is_ai_generated=is_ai,
        is_animated=is_animated or None,
        source_tags=raw_tags,
        source_tag_details=tag_details,
        media=media,
        extra=extra,
    )


def preview(ctx: PluginContext, target: str, _payload: dict[str, Any]) -> dict[str, Any]:
    return {"artworks": [_fetch_artwork(ctx, target)]}


def scrape(ctx: PluginContext, target: str, _payload: dict[str, Any]) -> dict[str, Any]:
    return {"artworks": [_fetch_artwork(ctx, target)]}
