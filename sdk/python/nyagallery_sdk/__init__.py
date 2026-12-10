"""NyaGallery v2 Declarative Python Plugin SDK."""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
import json
from typing import Any
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import ProxyHandler, Request, build_opener


@dataclass
class SourceTag:
    name: str
    translated_name: str = ""
    locale: str = ""

    def to_dict(self) -> dict[str, Any]:
        d: dict[str, Any] = {"name": self.name}
        if self.translated_name:
            d["translated_name"] = self.translated_name
        if self.locale:
            d["locale"] = self.locale
        return d


@dataclass
class MediaSpec:
    url: str = ""
    filename: str = ""
    page_index: int | None = None
    headers: dict[str, str] = field(default_factory=dict)
    width: int | None = None
    height: int | None = None
    mime_type: str = ""
    is_animated: bool | None = None
    inline_base64: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {k: v for k, v in asdict(self).items() if v is not None and v != "" and v != {}}


@dataclass
class ArtworkRecord:
    source: str
    source_id: str
    title: str
    media: list[MediaSpec] = field(default_factory=list)
    artist_id: str = ""
    artist_name: str = ""
    original_url: str = ""
    artwork_date: str = ""
    published_at: str = ""
    source_updated_at: str = ""
    source_type: str = "illustration"
    age_rating: str = "safe"
    is_ai_generated: bool | None = None
    is_animated: bool | None = None
    source_tags: list[str] = field(default_factory=list)
    source_tag_details: list[SourceTag] = field(default_factory=list)
    canonical_tags: list[str] = field(default_factory=list)
    extra: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "source": self.source,
            "source_id": str(self.source_id),
            "title": self.title,
            "artist_id": str(self.artist_id),
            "artist_name": self.artist_name,
            "original_url": self.original_url,
            "artwork_date": self.artwork_date,
            "published_at": self.published_at,
            "source_updated_at": self.source_updated_at,
            "source_type": self.source_type,
            "age_rating": self.age_rating,
            "source_tags": list(self.source_tags),
            "source_tag_details": [t.to_dict() for t in self.source_tag_details],
            "canonical_tags": list(self.canonical_tags),
            "media": [m.to_dict() for m in self.media],
        }
        if self.is_ai_generated is not None:
            out["is_ai_generated"] = self.is_ai_generated
        if self.is_animated is not None:
            out["is_animated"] = self.is_animated
        if self.extra:
            out["extra"] = self.extra
        return out


@dataclass
class PostAttachment:
    remote_url: str = ""
    thumbnail_url: str = ""
    mime_type: str = ""
    width: int | None = None
    height: int | None = None
    description: str = ""
    is_sensitive: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {k: v for k, v in asdict(self).items() if v is not None and v != "" and v is not False}


@dataclass
class PostRecord:
    source: str
    source_id: str
    content: str
    author_id: str = ""
    author_name: str = ""
    author_handle: str = ""
    author_avatar_url: str = ""
    content_warning: str = ""
    posted_at: str = ""
    source_url: str = ""
    language: str = ""
    visibility: str = "public"
    age_rating: str = "safe"
    tags: list[str] = field(default_factory=list)
    canonical_tags: list[str] = field(default_factory=list)
    attachments: list[PostAttachment] = field(default_factory=list)
    metrics: dict[str, int] = field(default_factory=dict)
    extra: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "source": self.source,
            "source_id": str(self.source_id),
            "author_id": str(self.author_id),
            "author_name": self.author_name,
            "author_handle": self.author_handle,
            "author_avatar_url": self.author_avatar_url,
            "content": self.content,
            "content_warning": self.content_warning,
            "posted_at": self.posted_at,
            "source_url": self.source_url,
            "language": self.language,
            "visibility": self.visibility,
            "age_rating": self.age_rating,
            "tags": list(self.tags),
            "canonical_tags": list(self.canonical_tags),
            "attachments": [a.to_dict() for a in self.attachments],
        }
        if self.metrics:
            out["metrics"] = self.metrics
        if self.extra:
            out["extra"] = self.extra
        return out


class PluginHTTP:
    """Zero-dependency HTTP helper automatically honoring configured proxy_url and custom headers."""

    def __init__(self, proxy_url: str = "", timeout: float = 30.0) -> None:
        self.proxy_url = (proxy_url or "").strip()
        self.timeout = timeout
        handlers = []
        if self.proxy_url:
            handlers.append(ProxyHandler({"http": self.proxy_url, "https": self.proxy_url}))
        self._opener = build_opener(*handlers)

    def request_json(
        self,
        method: str,
        url: str,
        *,
        headers: dict[str, str] | None = None,
        json_body: dict[str, Any] | None = None,
    ) -> Any:
        hdrs = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 NyaGallery/2.0",
            "Accept": "application/json",
        }
        if headers:
            hdrs.update(headers)
        data = None
        if json_body is not None:
            data = json.dumps(json_body).encode("utf-8")
            hdrs.setdefault("Content-Type", "application/json")
        req = Request(url, data=data, headers=hdrs, method=method.upper())
        try:
            with self._opener.open(req, timeout=self.timeout) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
                return json.loads(raw)
        except HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")[:300]
            raise RuntimeError(f"HTTP {exc.code} from {url}: {detail}") from exc

    def get_json(self, url: str, *, headers: dict[str, str] | None = None) -> Any:
        return self.request_json("GET", url, headers=headers)

    def post_json(self, url: str, body: dict[str, Any], *, headers: dict[str, str] | None = None) -> Any:
        return self.request_json("POST", url, headers=headers, json_body=body)


class PluginContext:
    def __init__(self, req: dict[str, Any]) -> None:
        self.plugin_id: str = str(req.get("plugin_id") or "")
        self.config: dict[str, Any] = dict(req.get("config") or {})
        self.api_base: str = str(req.get("api_base") or "").rstrip("/")
        self.token: str = str(req.get("token") or "")
        self.logs: list[str] = []
        self.http = PluginHTTP(proxy_url=str(self.config.get("proxy_url") or ""))

    def log(self, message: str) -> None:
        self.logs.append(str(message))

    def call_service(self, capability: str, payload: dict[str, Any]) -> Any:
        """Invoke another plugin's capability transparently through Go Core (e.g. Go WASM from Python)."""
        if not self.api_base or not self.token:
            return None
        url = f"{self.api_base}/internal/plugin-api/v1/services/{quote(capability, safe='')}"
        helper = PluginHTTP(timeout=20.0)
        res = helper.post_json(url, payload, headers={"X-Plugin-Token": self.token})
        if isinstance(res, dict) and "data" in res:
            return res["data"]
        return res
