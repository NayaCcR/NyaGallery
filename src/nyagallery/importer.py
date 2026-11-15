"""Background executor for web import jobs (import_jobs table).

Supported sources:
- ``local_directory`` / ``nas``: files under a directory that must sit inside one of the
  configured ``[import] allowed_roots``. Symlinks are resolved and must stay inside the root.
- ``url_list``: direct image URLs fetched through the SSRF-guarded ``fetch_remote_image``.

Progress is checkpointed per item (cursor / succeeded / failed / failed_indices), so a paused or
interrupted job resumes where it stopped and ``retry_failed`` only re-runs failed items.
"""

from __future__ import annotations

import base64
import datetime as _dt
import hashlib
import hmac
import logging
import mimetypes
import threading
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from dataclasses import dataclass, replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Iterable

from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from nyagallery.db import (
    AssetModel,
    ImportJobModel,
    create_transcode_job,
    create_upload_log,
    upsert_asset,
    upsert_user_asset,
)
from nyagallery.metadata import GalleryMetadata, make_asset_key, utc_now_iso
from nyagallery.remote_upload import RemoteImageError, fetch_remote_image
from nyagallery.storage import GalleryStorage, OriginalAlreadyExistsError, StorageError, sha256_bytes
from nyagallery.tags import TagCatalog, TagNotFoundError, source_tag_details_from_extra

LOGGER = logging.getLogger("nyagallery.importer")

MEDIA_SUFFIXES = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif", ".bmp", ".tif", ".tiff", ".heic", ".heif", ".mp4", ".webm", ".mov"}
LOCAL_SOURCES = {"local_directory", "nas"}
REMOTE_OBJECT_SOURCES = {"s3", "webdav"}
SUPPORTED_SOURCES = LOCAL_SOURCES | {"url_list"} | REMOTE_OBJECT_SOURCES
MAX_ERRORS_KEPT = 50
MAX_URLS = 5000
MAX_REMOTE_OBJECTS = 5000


class ImportConfigError(ValueError):
    """Raised for an import job whose source configuration is not allowed or invalid."""


@dataclass(frozen=True)
class ImportItem:
    index: int
    key: str
    location: str
    kind: str  # "file" | "url"


def resolve_local_root(directory: str, allowed_roots: Iterable[str]) -> Path:
    """Resolve ``directory`` and require it to be inside one of ``allowed_roots`` (after symlinks)."""
    if not directory or not str(directory).strip():
        raise ImportConfigError("source_config.path is required")
    roots = [Path(root).expanduser().resolve() for root in allowed_roots if str(root).strip()]
    if not roots:
        raise ImportConfigError("local imports are disabled: set [import] allowed_roots in nyagallery.toml")
    target = Path(str(directory).strip()).expanduser().resolve()
    for root in roots:
        if target == root or root in target.parents:
            if not target.is_dir():
                raise ImportConfigError(f"not a directory: {target}")
            return target
    raise ImportConfigError(f"path is outside the allowed import roots: {target}")


def validate_job_config(source_type: str, config: dict[str, object], allowed_roots: Iterable[str]) -> dict[str, object]:
    """Normalise and validate a job's source_config at creation time; raises ImportConfigError."""
    if source_type not in SUPPORTED_SOURCES:
        raise ImportConfigError(f"unsupported source type: {source_type}")
    normalized: dict[str, object] = {
        "visibility": "public" if config.get("visibility") == "public" else "private",
        "generate_cache": bool(config.get("generate_cache", True)),
        "skip_duplicates": bool(config.get("skip_duplicates", True)),
        "tags": [str(tag).strip() for tag in (config.get("tags") or []) if str(tag).strip()][:50] if isinstance(config.get("tags"), list) else [],
    }
    if source_type in LOCAL_SOURCES:
        root = resolve_local_root(str(config.get("path") or ""), allowed_roots)
        normalized["path"] = str(root)
        normalized["recursive"] = bool(config.get("recursive", True))
    elif source_type == "s3":
        endpoint = str(config.get("endpoint") or "").strip().rstrip("/")
        bucket = str(config.get("bucket") or "").strip()
        if not endpoint.startswith(("http://", "https://")):
            raise ImportConfigError("source_config.endpoint must be an http:// or https:// URL")
        if not bucket:
            raise ImportConfigError("source_config.bucket is required for s3 imports")
        normalized["endpoint"] = endpoint
        normalized["bucket"] = bucket
        normalized["region"] = str(config.get("region") or "us-east-1").strip() or "us-east-1"
        normalized["prefix"] = str(config.get("prefix") or "").strip().lstrip("/")
        normalized["access_key_id"] = str(config.get("access_key_id") or "").strip()
        normalized["access_key_secret"] = str(config.get("access_key_secret") or "").strip()
    elif source_type == "webdav":
        endpoint = str(config.get("endpoint") or "").strip().rstrip("/")
        if not endpoint.startswith(("http://", "https://")):
            raise ImportConfigError("source_config.endpoint must be an http:// or https:// URL")
        normalized["endpoint"] = endpoint
        normalized["root_path"] = str(config.get("root_path") or config.get("prefix") or "").strip().strip("/")
        normalized["username"] = str(config.get("username") or "").strip()
        normalized["password"] = str(config.get("password") or "")
    else:
        raw = config.get("urls")
        urls = raw if isinstance(raw, list) else str(raw or "").split()
        cleaned = [str(url).strip() for url in urls if str(url).strip()]
        if not cleaned:
            raise ImportConfigError("source_config.urls is empty")
        if len(cleaned) > MAX_URLS:
            raise ImportConfigError(f"at most {MAX_URLS} URLs per job")
        for url in cleaned:
            if not url.startswith(("http://", "https://")):
                raise ImportConfigError(f"unsupported URL: {url[:120]}")
        normalized["urls"] = cleaned
    return normalized


def _s3_signed_headers(
    method: str,
    url: str,
    *,
    region: str,
    access_key_id: str,
    access_key_secret: str,
) -> dict[str, str]:
    parsed = urllib.parse.urlsplit(url)
    host = parsed.netloc
    if not access_key_id or not access_key_secret:
        return {"Host": host}
    now = _dt.datetime.now(_dt.timezone.utc)
    amz_date = now.strftime("%Y%m%dT%H%M%SZ")
    date_stamp = now.strftime("%Y%m%d")
    payload_hash = hashlib.sha256(b"").hexdigest()
    canonical_uri = urllib.parse.quote(parsed.path or "/", safe="/-_.~")
    query_pairs = sorted(urllib.parse.parse_qsl(parsed.query, keep_blank_values=True))
    canonical_query = "&".join(
        f"{urllib.parse.quote(k, safe='-_.~')}={urllib.parse.quote(v, safe='-_.~')}"
        for k, v in query_pairs
    )
    canonical_headers = f"host:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}\n"
    signed_headers = "host;x-amz-content-sha256;x-amz-date"
    canonical_request = "\n".join(
        [method, canonical_uri, canonical_query, canonical_headers, signed_headers, payload_hash]
    )
    scope = f"{date_stamp}/{region}/s3/aws4_request"
    string_to_sign = "\n".join(
        ["AWS4-HMAC-SHA256", amz_date, scope, hashlib.sha256(canonical_request.encode("utf-8")).hexdigest()]
    )

    def _sign(key: bytes, msg: str) -> bytes:
        return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()

    signing_key = _sign(
        _sign(_sign(_sign(f"AWS4{access_key_secret}".encode("utf-8"), date_stamp), region), "s3"),
        "aws4_request",
    )
    signature = hmac.new(signing_key, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()
    auth = (
        f"AWS4-HMAC-SHA256 Credential={access_key_id}/{scope}, "
        f"SignedHeaders={signed_headers}, Signature={signature}"
    )
    return {
        "Host": host,
        "x-amz-date": amz_date,
        "x-amz-content-sha256": payload_hash,
        "Authorization": auth,
    }


def _list_s3_items(config: dict[str, object]) -> list[ImportItem]:
    endpoint = str(config.get("endpoint") or "").rstrip("/")
    bucket = str(config.get("bucket") or "").strip()
    region = str(config.get("region") or "us-east-1").strip() or "us-east-1"
    prefix = str(config.get("prefix") or "").strip().lstrip("/")
    ak = str(config.get("access_key_id") or "").strip()
    sk = str(config.get("access_key_secret") or "").strip()

    items: list[ImportItem] = []
    continuation: str | None = None
    while len(items) < MAX_REMOTE_OBJECTS:
        params: dict[str, str] = {"list-type": "2", "max-keys": "1000"}
        if prefix:
            params["prefix"] = prefix
        if continuation:
            params["continuation-token"] = continuation
        list_url = f"{endpoint}/{urllib.parse.quote(bucket, safe='')}?{urllib.parse.urlencode(params)}"
        headers = _s3_signed_headers("GET", list_url, region=region, access_key_id=ak, access_key_secret=sk)
        req = urllib.request.Request(list_url, headers=headers, method="GET")
        with urllib.request.urlopen(req, timeout=20) as resp:
            xml_bytes = resp.read(16 * 1024 * 1024)
        root = ET.fromstring(xml_bytes)
        for node in root.iter():
            if node.tag.endswith("Contents"):
                key_text = ""
                for child in node:
                    if child.tag.endswith("Key") and child.text:
                        key_text = child.text.strip()
                if not key_text or key_text.endswith("/"):
                    continue
                if Path(key_text).suffix.casefold() not in MEDIA_SUFFIXES:
                    continue
                obj_url = f"{endpoint}/{urllib.parse.quote(bucket, safe='')}/{urllib.parse.quote(key_text, safe='/')}"
                items.append(ImportItem(len(items), key_text, obj_url, "s3"))
                if len(items) >= MAX_REMOTE_OBJECTS:
                    break
        next_token = None
        is_truncated = False
        for node in root.iter():
            if node.tag.endswith("IsTruncated") and (node.text or "").strip().lower() == "true":
                is_truncated = True
            elif node.tag.endswith("NextContinuationToken") and node.text:
                next_token = node.text.strip()
        if not is_truncated or not next_token:
            break
        continuation = next_token
    return items


def _webdav_auth_headers(config: dict[str, object]) -> dict[str, str]:
    username = str(config.get("username") or "").strip()
    password = str(config.get("password") or "")
    if not username and not password:
        return {}
    token = base64.b64encode(f"{username}:{password}".encode("utf-8")).decode("ascii")
    return {"Authorization": f"Basic {token}"}


def _list_webdav_items(config: dict[str, object]) -> list[ImportItem]:
    endpoint = str(config.get("endpoint") or "").rstrip("/")
    root_path = str(config.get("root_path") or "").strip().strip("/")
    base_url = f"{endpoint}/{urllib.parse.quote(root_path, safe='/')}" if root_path else f"{endpoint}/"
    if not base_url.endswith("/"):
        base_url += "/"
    headers = {"Depth": "infinity", **_webdav_auth_headers(config)}
    req = urllib.request.Request(base_url, headers=headers, method="PROPFIND")
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            xml_bytes = resp.read(16 * 1024 * 1024)
    except Exception:
        # Some WebDAV servers reject Depth: infinity; retry with Depth: 1.
        headers["Depth"] = "1"
        req = urllib.request.Request(base_url, headers=headers, method="PROPFIND")
        with urllib.request.urlopen(req, timeout=20) as resp:
            xml_bytes = resp.read(16 * 1024 * 1024)
    root = ET.fromstring(xml_bytes)
    items: list[ImportItem] = []
    seen: set[str] = set()
    for node in root.iter():
        if not node.tag.endswith("response"):
            continue
        href = ""
        is_collection = False
        for child in node.iter():
            if child.tag.endswith("href") and child.text and not href:
                href = child.text.strip()
            elif child.tag.endswith("collection"):
                is_collection = True
        if not href or is_collection or href.endswith("/"):
            continue
        full_url = urllib.parse.urljoin(base_url, href)
        decoded_name = urllib.parse.unquote(urllib.parse.urlsplit(full_url).path)
        if Path(decoded_name).suffix.casefold() not in MEDIA_SUFFIXES:
            continue
        if full_url in seen:
            continue
        seen.add(full_url)
        items.append(ImportItem(len(items), decoded_name.lstrip("/"), full_url, "webdav"))
        if len(items) >= MAX_REMOTE_OBJECTS:
            break
    return items


def list_items(source_type: str, config: dict[str, object], allowed_roots: Iterable[str]) -> list[ImportItem]:
    if source_type in LOCAL_SOURCES:
        root = resolve_local_root(str(config.get("path") or ""), allowed_roots)
        walker = root.rglob("*") if config.get("recursive", True) else root.glob("*")
        items: list[ImportItem] = []
        for path in sorted(walker):
            if not path.is_file() or path.suffix.casefold() not in MEDIA_SUFFIXES:
                continue
            resolved = path.resolve()
            if root not in resolved.parents:  # symlink escaping the root
                continue
            items.append(ImportItem(len(items), path.relative_to(root).as_posix(), str(resolved), "file"))
        return items
    if source_type == "s3":
        return _list_s3_items(config)
    if source_type == "webdav":
        return _list_webdav_items(config)
    urls = config.get("urls") or []
    return [ImportItem(index, f"url-{index}", str(url), "url") for index, url in enumerate(urls)]


class ImportRunner:
    """One worker thread per process; jobs run one at a time in creation order."""

    def __init__(
        self,
        *,
        storage: GalleryStorage,
        session_factory: sessionmaker[Session],
        catalog: TagCatalog,
        allowed_roots: Callable[[], Iterable[str]],
        max_file_bytes: Callable[[], int],
        save_catalog: Callable[[], None],
        schedule_transcode: Callable[[str, str], None],
        emit: Callable[[str, dict[str, object]], None],
    ) -> None:
        self.storage = storage
        self.session_factory = session_factory
        self.catalog = catalog
        self.allowed_roots = allowed_roots
        self.max_file_bytes = max_file_bytes
        self.save_catalog = save_catalog
        self.schedule_transcode = schedule_transcode
        self.emit = emit
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    # ---- lifecycle ----------------------------------------------------------------------
    def start(self) -> None:
        if self._thread is not None:
            return
        with self.session_factory() as db:
            # Jobs left "running" by a previous process resume from their checkpoint.
            for row in db.scalars(select(ImportJobModel).where(ImportJobModel.status == "running")):
                row.status = "queued"
            db.commit()
        self._thread = threading.Thread(target=self._loop, name="nyagallery-import", daemon=True)
        self._thread.start()
        self._wake.set()

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()
        if self._thread is not None:
            self._thread.join(timeout=10)
            self._thread = None

    def notify(self) -> None:
        self._wake.set()

    # ---- worker -------------------------------------------------------------------------
    def _loop(self) -> None:
        while not self._stop.is_set():
            self._wake.wait(timeout=30)
            self._wake.clear()
            while not self._stop.is_set():
                job_id = self._claim_next()
                if job_id is None:
                    break
                try:
                    self._run(job_id)
                except Exception as exc:  # never let one job kill the worker
                    LOGGER.exception("import job %s crashed", job_id)
                    self._finish(job_id, "failed", error=f"worker error: {type(exc).__name__}: {exc}")

    def _claim_next(self) -> str | None:
        with self.session_factory() as db:
            row = db.scalar(select(ImportJobModel).where(ImportJobModel.status == "queued").order_by(ImportJobModel.id))
            if row is None:
                return None
            row.status = "running"
            row.updated_at = datetime.now(timezone.utc)
            db.commit()
            return row.job_id

    def _run(self, job_id: str) -> None:
        with self.session_factory() as db:
            row = db.scalar(select(ImportJobModel).where(ImportJobModel.job_id == job_id))
            if row is None:
                return
            config = dict(row.source_config or {})
            source_type = row.source_type
            owner_id = row.owner_user_id
            retry_only = list(config.pop("_retry_indices", []) or [])
            if retry_only:
                row.source_config = config  # consume the retry marker
                db.commit()
        try:
            items = list_items(source_type, config, self.allowed_roots())
        except (ImportConfigError, OSError) as exc:
            self._finish(job_id, "failed", error=str(exc))
            return
        owner = self._owner(owner_id)
        with self.session_factory() as db:
            row = db.scalar(select(ImportJobModel).where(ImportJobModel.job_id == job_id))
            row.total = len(items)
            if retry_only:
                row.failed = max(0, int(row.failed or 0) - len(retry_only))
                row.failed_indices = [index for index in (row.failed_indices or []) if index not in set(retry_only)]
            db.commit()
            start = 0 if retry_only else int(row.cursor or 0)
        queue = [items[i] for i in retry_only if 0 <= i < len(items)] if retry_only else items[start:]
        for item in queue:
            if self._stop.is_set() or self._status(job_id) != "running":
                return  # paused or shutting down; checkpoint already persisted
            ok, error = self._ingest(item, config, owner)
            with self.session_factory() as db:
                row = db.scalar(select(ImportJobModel).where(ImportJobModel.job_id == job_id))
                if not retry_only:
                    row.cursor = item.index + 1
                if ok:
                    row.succeeded = int(row.succeeded or 0) + 1
                else:
                    row.failed = int(row.failed or 0) + 1
                    row.failed_indices = sorted(set(row.failed_indices or []) | {item.index})
                    errors = list(row.errors or [])
                    errors.append(f"{item.key}: {error}"[:300])
                    row.errors = errors[-MAX_ERRORS_KEPT:]
                row.updated_at = datetime.now(timezone.utc)
                db.commit()
        self.save_catalog()
        with self.session_factory() as db:
            row = db.scalar(select(ImportJobModel).where(ImportJobModel.job_id == job_id))
            if row.status == "running":
                row.cursor = row.total
                row.status = "failed" if row.failed and not row.succeeded else "succeeded"
                row.updated_at = datetime.now(timezone.utc)
                db.commit()
            final = {"job_id": job_id, "status": row.status, "succeeded": row.succeeded, "failed": row.failed}
        self.emit("import.finished", final)

    def _status(self, job_id: str) -> str | None:
        with self.session_factory() as db:
            return db.scalar(select(ImportJobModel.status).where(ImportJobModel.job_id == job_id))

    def _finish(self, job_id: str, status: str, *, error: str | None = None) -> None:
        with self.session_factory() as db:
            row = db.scalar(select(ImportJobModel).where(ImportJobModel.job_id == job_id))
            if row is None:
                return
            row.status = status
            if error:
                row.errors = (list(row.errors or []) + [error[:300]])[-MAX_ERRORS_KEPT:]
            row.updated_at = datetime.now(timezone.utc)
            db.commit()

    def _owner(self, owner_id: int | None) -> tuple[int | None, str]:
        from nyagallery.db import UserModel

        if owner_id is None:
            return None, "import"
        with self.session_factory() as db:
            user = db.get(UserModel, owner_id)
            return owner_id, (user.username if user else "import")

    # ---- one item -----------------------------------------------------------------------
    def _read(self, item: ImportItem, config: dict[str, object] | None = None) -> tuple[bytes, str, str | None]:
        limit = max(1, int(self.max_file_bytes()))
        cfg = config or {}
        if item.kind == "file":
            path = Path(item.location)
            size = path.stat().st_size
            if size > limit:
                raise ValueError(f"file is larger than the import limit ({size} > {limit} bytes)")
            content = path.read_bytes()
            mime = mimetypes.guess_type(path.name)[0]
            return content, path.name, mime
        if item.kind == "s3":
            headers = _s3_signed_headers(
                "GET",
                item.location,
                region=str(cfg.get("region") or "us-east-1"),
                access_key_id=str(cfg.get("access_key_id") or ""),
                access_key_secret=str(cfg.get("access_key_secret") or ""),
            )
            req = urllib.request.Request(item.location, headers=headers, method="GET")
            with urllib.request.urlopen(req, timeout=30) as resp:
                content = resp.read(limit + 1)
                if len(content) > limit:
                    raise ValueError(f"object exceeds import limit ({limit} bytes)")
                mime = resp.headers.get("Content-Type") or mimetypes.guess_type(item.key)[0]
            return content, Path(item.key).name, mime
        if item.kind == "webdav":
            req = urllib.request.Request(item.location, headers=_webdav_auth_headers(cfg), method="GET")
            with urllib.request.urlopen(req, timeout=30) as resp:
                content = resp.read(limit + 1)
                if len(content) > limit:
                    raise ValueError(f"object exceeds import limit ({limit} bytes)")
                mime = resp.headers.get("Content-Type") or mimetypes.guess_type(item.key)[0]
            return content, Path(item.key).name, mime
        remote = fetch_remote_image(item.location, limit)
        return remote.content, remote.filename, remote.content_type

    def _ingest(self, item: ImportItem, config: dict[str, object], owner: tuple[int | None, str]) -> tuple[bool, str]:
        owner_id, owner_name = owner
        try:
            content, filename, mime = self._read(item, config)
        except (OSError, ValueError, RemoteImageError) as exc:
            return False, str(getattr(exc, "detail", None) or exc)[:200]
        sniffed = sniff_media_type(content)
        if sniffed is None:
            return False, "not a supported image or video (content check failed)"
        mime = sniffed
        digest = sha256_bytes(content)
        with self.session_factory() as db:
            existing = db.scalar(select(AssetModel).where(AssetModel.file_sha256 == digest))
            if existing is not None and config.get("skip_duplicates", True):
                return True, ""
        asset_key = make_asset_key("import", digest[:16])
        safe_name = Path(filename).name[:200] or f"{digest[:16]}.bin"
        try:
            stored = self.storage.write_original(asset_key, safe_name, content, content_type=mime)
        except OriginalAlreadyExistsError:
            return True, ""
        except StorageError as exc:
            return False, str(exc)[:200]
        from nyagallery.media import probe_media_size

        try:
            width, height = probe_media_size(stored.path, mime_type=mime)
        except Exception:
            width, height = None, None
        requested = _known_tags(self.catalog, config.get("tags") or [])
        metadata = GalleryMetadata(
            source="import",
            source_id=digest[:16],
            title=Path(safe_name).stem,
            artist_id="",
            artist_name="",
            original_url=item.location if item.kind == "url" else "",
            crawl_time=utc_now_iso(),
            file_sha256=stored.sha256,
            original_filename=Path(safe_name).stem,
            original_path=stored.relative_path,
            pixiv_tags=(),
            canonical_tags=requested,
            mime_type=mime,
            width=width,
            height=height,
            extra={"import_source": item.kind, "import_key": item.key},
            uploader_user_id=owner_id,
            uploader_username=owner_name,
        )
        try:
            self.storage.write_metadata(metadata)
        except Exception:
            metadata = self.storage.read_metadata(asset_key)
        tags = self.catalog.canonicalize_tags(
            pixiv_tags=metadata.pixiv_tags,
            source_tag_details=source_tag_details_from_extra(metadata.extra),
            canonical_tags=metadata.canonical_tags,
            source=metadata.source,
            artist_name=metadata.artist_name,
            uploader_username=metadata.uploader_username,
            width=metadata.width,
            height=metadata.height,
            artwork_date=metadata.artwork_date,
            source_type=metadata.source_type,
            age_rating=metadata.age_rating,
            is_ai_generated=metadata.is_ai_generated,
            is_animated=metadata.is_animated,
            mime_type=metadata.mime_type,
        )
        job_id = None
        with self.session_factory() as db:
            duplicate_of = db.scalar(select(AssetModel.asset_key).where(AssetModel.file_sha256 == digest, AssetModel.asset_key != asset_key))
            asset = upsert_asset(db, self.storage, metadata, tags, duplicate_of=duplicate_of)
            if owner_id is not None:
                upsert_user_asset(db, user_id=owner_id, asset_key=asset.asset_key, visibility=str(config.get("visibility") or "private"))
            if config.get("generate_cache", True):
                job_id = create_transcode_job(db, asset, source="import", file_size=stored.size).job_id
            create_upload_log(
                db,
                asset_key=asset.asset_key,
                uploader_user_id=owner_id,
                uploader_username=owner_name,
                original_filename=safe_name,
                file_size=stored.size,
                mime_type=mime,
                event="import",
                status="success",
                message="imported",
                extra={"import_key": item.key, "transcode_job_id": job_id, "duplicate_of": duplicate_of},
            )
            db.commit()
        if job_id:
            self.schedule_transcode(asset_key, job_id)
        self.emit("asset.created", {"asset_key": asset_key, "source": "import", "uploader_user_id": owner_id, "duplicate_of": duplicate_of})
        return True, ""


_SIGNATURES: tuple[tuple[bytes, int, str], ...] = (
    (b"\xff\xd8\xff", 0, "image/jpeg"),
    (b"\x89PNG\r\n\x1a\n", 0, "image/png"),
    (b"GIF87a", 0, "image/gif"),
    (b"GIF89a", 0, "image/gif"),
    (b"BM", 0, "image/bmp"),
    (b"II*\x00", 0, "image/tiff"),
    (b"MM\x00*", 0, "image/tiff"),
    (b"\x1aE\xdf\xa3", 0, "video/webm"),
)


def sniff_media_type(content: bytes) -> str | None:
    """Media type from the file's magic bytes, or None if it is not a supported image/video."""
    head = content[:32]
    for magic, offset, mime in _SIGNATURES:
        if head[offset : offset + len(magic)] == magic:
            return mime
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    if head[4:8] == b"ftyp":
        brand = head[8:12]
        if brand in {b"avif", b"avis"}:
            return "image/avif"
        if brand in {b"heic", b"heix", b"hevc", b"mif1", b"msf1"}:
            return "image/heic"
        if brand in {b"qt  "}:
            return "video/quicktime"
        return "video/mp4"
    return None


def _known_tags(catalog: TagCatalog, names: Iterable[str]) -> tuple[str, ...]:
    """Canonical names of the requested tags that exist; unknown tags are skipped, not created."""
    known: list[str] = []
    for name in names:
        try:
            known.append(catalog.require(str(name)).name)
        except TagNotFoundError:
            continue
    return tuple(dict.fromkeys(known))


def retry_failed(db: Session, row: ImportJobModel) -> None:
    """Mark only the failed items of a finished job for re-run."""
    failed = list(row.failed_indices or [])
    if not failed:
        raise ImportConfigError("no failed items to retry")
    config = dict(row.source_config or {})
    config["_retry_indices"] = failed
    row.source_config = config
    row.status = "queued"


__all__ = ["ImportConfigError", "ImportRunner", "SUPPORTED_SOURCES", "resolve_local_root", "retry_failed", "validate_job_config", "replace"]
