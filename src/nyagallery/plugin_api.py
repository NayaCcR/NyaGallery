"""Stable Plugin SDK (`plugin_api`) for official and third-party NyaGallery plugins.

All official and third-party plugins should interact with core capabilities through
this module and the services attached to :class:`nyagallery.plugin_host.PluginContext`,
rather than importing private helpers from :mod:`nyagallery.app`.
"""

from __future__ import annotations

from collections.abc import Iterable, Iterator
import logging
import secrets
import threading
from pathlib import Path
from typing import Annotated, Any, Callable

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from nyagallery.auth import Principal, permissions_for_role
from nyagallery.config import NyaGalleryConfig, load_config, network_proxy_for
from nyagallery.db import (
    AssetModel,
    ImportJobModel,
    TranscodeJobModel,
    UploadLogModel,
    _datetime_to_iso,
    any_users,
    authenticate_api_token_with_scopes,
    authenticate_login_session,
    create_transcode_job,
    create_upload_log,
    update_transcode_job,
    upsert_asset,
    upsert_user_asset,
)
from nyagallery.media import MediaGenerator, media_limits_from_config
from nyagallery.plugins import CURRENT_PLUGIN_API_VERSION
from nyagallery.storage import GalleryStorage
from nyagallery.tags import TagCatalog, source_tag_details_from_extra

PLUGIN_API_VERSION = CURRENT_PLUGIN_API_VERSION

SESSION_COOKIE = "nya_session"
CSRF_COOKIE = "nya_csrf"
CSRF_HEADER = "x-csrf-token"
SYNC_LOG_ASSET_KEYS_LIMIT = 500

bearer = HTTPBearer(auto_error=False)

_ACTIVE_PLUGIN_HOSTS: list[Any] = []
_HOST_LOCK = threading.RLock()


def register_active_plugin_host(host: Any) -> None:
    with _HOST_LOCK:
        if host not in _ACTIVE_PLUGIN_HOSTS:
            _ACTIVE_PLUGIN_HOSTS.append(host)


def unregister_active_plugin_host(host: Any) -> None:
    with _HOST_LOCK:
        if host in _ACTIVE_PLUGIN_HOSTS:
            _ACTIVE_PLUGIN_HOSTS.remove(host)


def new_trace_id() -> str:
    return secrets.token_hex(8)


def emit_plugin_event(event: str, payload: dict[str, Any], *, trace_id: str | None = None) -> str:
    """Fire a core event to every live plugin host. Safe from background threads; never raises."""
    tid = trace_id or str(payload.get("trace_id") or "") or new_trace_id()
    enriched = dict(payload)
    enriched.setdefault("trace_id", tid)
    with _HOST_LOCK:
        hosts = list(_ACTIVE_PLUGIN_HOSTS)
    for host in hosts:
        host.emit(event, enriched, trace_id=tid)
    return tid


def active_plugin_service(name: str) -> Any | None:
    """Return the first enabled plugin implementation of ``name`` across active hosts."""
    with _HOST_LOCK:
        hosts = list(_ACTIVE_PLUGIN_HOSTS)
    for host in hosts:
        impl = host.service(name)
        if impl is not None:
            return impl
    return None


# ---- Shared FastAPI dependencies & auth helpers ------------------------------------------


def get_db(request: Request) -> Iterator[Session]:
    state = request.app.state.nyagallery
    with state.session_factory() as session:
        yield session


def principal_from_state(request: Request) -> Principal | None:
    username = getattr(request.state, "nyagallery_username", None)
    role = getattr(request.state, "nyagallery_role", None)
    if not username or not role or role == "guest":
        return None
    user_id = getattr(request.state, "nyagallery_user_id", None)
    raw_permissions = getattr(request.state, "nyagallery_permissions", None)
    permissions = frozenset(raw_permissions) if isinstance(raw_permissions, (list, tuple, set, frozenset)) else None
    return Principal(str(username), str(role), user_id if isinstance(user_id, int) else None, permissions)


def is_admin_principal(principal: Principal) -> bool:
    return principal.has_permission("admin")


def require_self_or_admin(username: str, principal: Principal) -> None:
    if is_admin_principal(principal):
        return
    if username.strip().casefold() == principal.username.strip().casefold():
        return
    raise HTTPException(status_code=403, detail="permission denied")


def require_permission(permission: str):
    def dependency(
        request: Request,
        credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
        db: Session = Depends(get_db),
    ) -> Principal:
        state_principal = principal_from_state(request)
        state_auth_method = getattr(request.state, "nyagallery_auth_method", None)
        if credentials:
            if state_auth_method == "bearer" and state_principal:
                if state_principal.has_permission(permission):
                    return state_principal
                raise HTTPException(status_code=403, detail="permission denied")
            authenticated = authenticate_api_token_with_scopes(db, credentials.credentials)
            if authenticated:
                user, scopes = authenticated
                principal = Principal(user.username, user.role, user.id, scopes)
                if principal.has_permission(permission):
                    return principal
            raise HTTPException(status_code=403, detail="permission denied")

        session_token = request.cookies.get(SESSION_COOKIE, "")
        if session_token:
            if state_auth_method == "session" and state_principal:
                if permission in permissions_for_role(state_principal.role):
                    return state_principal
                raise HTTPException(status_code=403, detail="permission denied")
            authenticated = authenticate_login_session(db, session_token)
            if authenticated:
                user, login_session = authenticated
                request.state.nyagallery_auth_method = "session"
                request.state.nyagallery_csrf_token = login_session.csrf_token
                if permission in permissions_for_role(user.role):
                    return Principal(user.username, user.role, user.id)
                raise HTTPException(status_code=403, detail="permission denied")

        if permission in permissions_for_role("guest"):
            return Principal("guest", "guest")
        if not any_users(db):
            raise HTTPException(
                status_code=401,
                detail="no users exist yet; create the first account with `nyagallery setup` on the server",
            )
        raise HTTPException(status_code=401, detail="login required")

    return dependency


DbSession = Annotated[Session, Depends(get_db)]
ApiPrincipal = Annotated[Principal, Depends(require_permission("api"))]
ViewPrincipal = Annotated[Principal, Depends(require_permission("view"))]
DownloadPrincipal = Annotated[Principal, Depends(require_permission("download"))]
EditTagsPrincipal = Annotated[Principal, Depends(require_permission("edit_tags"))]
UploadPrincipal = Annotated[Principal, Depends(require_permission("upload"))]
DeleteRequestPrincipal = Annotated[Principal, Depends(require_permission("delete_request"))]
AdminPrincipal = Annotated[Principal, Depends(require_permission("admin"))]
DeveloperPrincipal = Annotated[Principal, Depends(require_permission("developer"))]


# ---- Shared pure utilities ---------------------------------------------------------------


def model_dump(model: BaseModel) -> dict[str, object]:
    if hasattr(model, "model_dump"):
        return model.model_dump()  # type: ignore[no-any-return, union-attr]
    return model.dict()  # type: ignore[no-any-return]


def clip_log_text(value: str, limit: int = 500) -> str:
    text = str(value or "")
    return text if len(text) <= limit else f"{text[: max(0, limit - 3)]}..."


def sync_asset_keys(asset_keys: Iterable[str]) -> list[str]:
    """De-duplicated, bounded list of asset keys produced by one sync run."""
    return list(dict.fromkeys(key for key in asset_keys if key))[:SYNC_LOG_ASSET_KEYS_LIMIT]


def schedule_background_task(background_tasks: BackgroundTasks | None, func: Callable[..., Any], *args: Any) -> None:
    if background_tasks is not None:
        background_tasks.add_task(func, *args)
        return
    thread = threading.Thread(target=func, args=args, daemon=True)
    thread.start()


def storage_strategy_items(storage: GalleryStorage) -> list[dict[str, object]]:
    return [item.__dict__ for item in storage.storage_strategies()]


def storage_strategy_response(storage: GalleryStorage) -> dict[str, object]:
    return {
        "default_strategy": storage.default_storage_strategy(),
        "items": storage_strategy_items(storage),
    }


def save_catalog(storage: GalleryStorage, catalog: TagCatalog) -> None:
    catalog.save(storage.tags_dir / "catalog.json")


def asset_original_size(storage: GalleryStorage, asset: AssetModel) -> int | None:
    try:
        return storage.file_size(asset.original_path)
    except Exception:
        return None


def set_synced_assets_public(db: Session, asset_keys: Iterable[str], principal: Principal, enabled: bool) -> None:
    if not enabled or principal.user_id is None:
        return
    for asset_key in dict.fromkeys(key for key in asset_keys if key):
        asset = db.get(AssetModel, asset_key)
        if asset is not None and asset.uploader_user_id == principal.user_id:
            upsert_user_asset(db, user_id=principal.user_id, asset_key=asset_key, visibility="public")


def update_sync_log(
    db: Session,
    log_id: int,
    *,
    status: str | None = None,
    message: str | None = None,
    extra: dict[str, object] | None = None,
) -> None:
    log = db.get(UploadLogModel, log_id)
    if log is None:
        return
    finished = status in {"success", "error"} and log.status not in {"success", "error"}
    if status is not None:
        log.status = status
    if message is not None:
        log.message = clip_log_text(message)
    if extra:
        current = dict(log.extra or {})
        current.update(extra)
        log.extra = current
    db.flush()
    if finished:
        emit_plugin_event(
            "sync.finished",
            {
                "log_id": log.id,
                "event": log.event,
                "status": log.status,
                "uploader_user_id": log.uploader_user_id,
                "asset_keys": list((log.extra or {}).get("asset_keys") or []),
            },
        )


def commit_sync_log_update(
    session_factory: sessionmaker[Session],
    log_id: int,
    *,
    status: str,
    message: str,
    extra: dict[str, object],
) -> None:
    with session_factory() as session:
        update_sync_log(session, log_id, status=status, message=message, extra=extra)
        session.commit()


def import_job_to_dict(row: ImportJobModel) -> dict[str, object]:
    total = int(row.total or 0)
    cursor = int(row.cursor or 0)
    return {
        "job_id": row.job_id,
        "source_type": row.source_type,
        "status": row.status,
        "total": total,
        "cursor": cursor,
        "succeeded": row.succeeded,
        "failed": row.failed,
        "errors": row.errors or [],
        "failed_indices": row.failed_indices or [],
        "progress": 100.0 if total == 0 and row.status == "succeeded" else (cursor / total * 100.0 if total else 0.0),
        "created_at": _datetime_to_iso(row.created_at),
        "updated_at": _datetime_to_iso(row.updated_at),
    }


def run_builtin_transcode_job(
    storage: GalleryStorage,
    session_factory: sessionmaker[Session],
    catalog: TagCatalog,
    asset_key: str,
    job_id: str,
) -> None:
    """Built-in media cache generation worker (used by official.transcode or core fallback)."""

    def report(payload: dict[str, object]) -> None:
        with session_factory() as session:
            update_transcode_job(session, job_id, status="running", **payload)
            session.commit()

    try:
        metadata = storage.read_metadata(asset_key)
        with session_factory() as session:
            job = session.scalar(select(TranscodeJobModel).where(TranscodeJobModel.job_id == job_id))
            target_format = job.target_format if job else None
            update_transcode_job(
                session,
                job_id,
                status="running",
                stage="starting",
                progress=0.0,
                message="starting media cache generation",
            )
            session.commit()
        generated = MediaGenerator(
            storage,
            limits=media_limits_from_config(load_config().media),
        ).generate_for_metadata(metadata, target_format=target_format, progress=report)
        metadata = storage.read_metadata(asset_key)
        tags = catalog.canonicalize_tags(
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
        with session_factory() as session:
            existing = session.get(AssetModel, metadata.asset_key)
            duplicate_of = existing.duplicate_of if existing else None
            if duplicate_of is None:
                duplicate_of = session.scalar(
                    select(AssetModel.asset_key).where(
                        AssetModel.file_sha256 == metadata.file_sha256,
                        AssetModel.asset_key != metadata.asset_key,
                    )
                )
            upsert_asset(session, storage, metadata, tags, duplicate_of=duplicate_of)
            update_transcode_job(
                session,
                job_id,
                status="success",
                stage="done",
                progress=100.0,
                kind=generated.kind,
                message="media cache generated",
            )
            create_upload_log(
                session,
                asset_key=metadata.asset_key,
                uploader_user_id=metadata.uploader_user_id,
                uploader_username=metadata.uploader_username,
                original_filename=metadata.original_filename,
                file_size=None,
                mime_type=metadata.mime_type,
                event="transcode",
                status="success",
                message=f"generated {generated.kind} preview",
                extra={"job_id": job_id},
            )
            session.commit()
        save_catalog(storage, catalog)
        emit_plugin_event(
            "transcode.finished",
            {"asset_key": asset_key, "job_id": job_id, "status": "success", "kind": generated.kind},
        )
    except Exception as exc:
        emit_plugin_event(
            "transcode.finished",
            {"asset_key": asset_key, "job_id": job_id, "status": "error", "error": str(exc)[:300]},
        )
        with session_factory() as session:
            failed_job = update_transcode_job(
                session,
                job_id,
                status="error",
                stage="error",
                progress=0.0,
                message="media cache generation failed",
                error=str(exc),
            )
            create_upload_log(
                session,
                asset_key=asset_key,
                uploader_user_id=failed_job.uploader_user_id if failed_job else None,
                uploader_username=failed_job.uploader_username if failed_job else None,
                original_filename="",
                file_size=None,
                mime_type=None,
                event="transcode",
                status="error",
                message=str(exc),
                extra={"job_id": job_id},
            )
            session.commit()


def generate_cache_and_refresh_asset(
    storage: GalleryStorage,
    session_factory: sessionmaker[Session],
    catalog: TagCatalog,
    asset_key: str,
    job_id: str,
) -> None:
    """Dispatch transcoding to the enabled transcode_provider plugin, or gracefully skip if disabled."""
    provider = active_plugin_service("transcode_provider")
    if callable(provider):
        provider(storage, session_factory, catalog, asset_key, job_id)
        return
    # If official.transcode is explicitly loaded and disabled, gracefully mark job skipped
    # instead of forcing transcode behind the admin's back; if no plugin host exists (CLI/tests),
    # run built-in transcoding directly.
    with _HOST_LOCK:
        hosts = list(_ACTIVE_PLUGIN_HOSTS)
    if hosts and any("official.transcode" in getattr(h, "_loaded", {}) for h in hosts):
        with session_factory() as session:
            update_transcode_job(
                session,
                job_id,
                status="error",
                stage="disabled",
                progress=0.0,
                message="transcode plugin is disabled",
                error="official.transcode plugin is disabled",
            )
            session.commit()
        return
    run_builtin_transcode_job(storage, session_factory, catalog, asset_key, job_id)


# ---- Scoped Plugin SDK Service Facades ---------------------------------------------------


class PluginLogger:
    """Structured plugin logger that prefixes every record with plugin name and trace_id."""

    def __init__(self, plugin_name: str, base_logger: logging.Logger | None = None) -> None:
        self.plugin_name = plugin_name
        self._logger = base_logger or logging.getLogger(f"nyagallery.plugin.{plugin_name}")

    def _fmt(self, message: str, trace_id: str | None) -> str:
        tid = trace_id or "-"
        return f"[plugin={self.plugin_name} trace={tid}] {message}"

    def info(self, message: str, *args: Any, trace_id: str | None = None) -> None:
        self._logger.info(self._fmt(message, trace_id), *args)

    def warning(self, message: str, *args: Any, trace_id: str | None = None) -> None:
        self._logger.warning(self._fmt(message, trace_id), *args)

    def error(self, message: str, *args: Any, trace_id: str | None = None) -> None:
        self._logger.error(self._fmt(message, trace_id), *args)

    def exception(self, message: str, *args: Any, trace_id: str | None = None) -> None:
        self._logger.exception(self._fmt(message, trace_id), *args)


class AssetService:
    """Permission-checked asset & catalog operations exposed to plugins."""

    def __init__(self, ctx: Any) -> None:
        self._ctx = ctx

    def _state(self) -> Any:
        return self._ctx._host.app.state.nyagallery

    @property
    def catalog(self) -> TagCatalog:
        self._ctx._require("read_assets")
        return self._state().catalog

    @property
    def post_store(self) -> Any:
        self._ctx._require("write_assets")
        return self._state().post_store

    def get(self, db: Session, asset_key: str) -> AssetModel | None:
        self._ctx._require("read_assets")
        return db.get(AssetModel, asset_key)

    def original_size(self, asset: AssetModel) -> int | None:
        self._ctx._require("read_assets")
        return asset_original_size(self._state().storage, asset)

    def set_public(self, db: Session, asset_keys: Iterable[str], principal: Principal, enabled: bool) -> None:
        self._ctx._require("write_assets")
        set_synced_assets_public(db, asset_keys, principal, enabled)

    def save_catalog(self) -> None:
        self._ctx._require("write_assets")
        state = self._state()
        save_catalog(state.storage, state.catalog)

    def generate_cache_and_refresh(self, asset_key: str, job_id: str) -> None:
        self._ctx._require("write_assets")
        state = self._state()
        generate_cache_and_refresh_asset(state.storage, state.session_factory, state.catalog, asset_key, job_id)


class JobService:
    """Permission-checked background job & sync log operations exposed to plugins."""

    def __init__(self, ctx: Any) -> None:
        self._ctx = ctx

    def _state(self) -> Any:
        return self._ctx._host.app.state.nyagallery

    @property
    def session_factory(self) -> sessionmaker[Session]:
        self._ctx._require("write_assets")
        return self._state().session_factory

    def schedule(self, background_tasks: BackgroundTasks | None, func: Callable[..., Any], *args: Any) -> None:
        self._ctx._require("write_assets")
        schedule_background_task(background_tasks, func, *args)

    def update_sync_log(
        self,
        db: Session,
        log_id: int,
        *,
        status: str | None = None,
        message: str | None = None,
        extra: dict[str, object] | None = None,
    ) -> None:
        self._ctx._require("write_assets")
        update_sync_log(db, log_id, status=status, message=message, extra=extra)

    def commit_sync_log(
        self,
        log_id: int,
        *,
        status: str,
        message: str,
        extra: dict[str, object],
    ) -> None:
        self._ctx._require("write_assets")
        commit_sync_log_update(self._state().session_factory, log_id, status=status, message=message, extra=extra)

    def create_transcode(
        self,
        db: Session,
        *,
        asset_key: str,
        uploader_user_id: int | None = None,
        uploader_username: str | None = None,
        file_size: int | None = None,
        source: str | None = None,
        target_format: str | None = None,
    ) -> TranscodeJobModel:
        self._ctx._require("write_assets")
        return create_transcode_job(
            db,
            asset_key=asset_key,
            uploader_user_id=uploader_user_id,
            uploader_username=uploader_username,
            file_size=file_size,
            source=source,
            target_format=target_format,
        )

    def import_job_to_dict(self, row: ImportJobModel) -> dict[str, object]:
        return import_job_to_dict(row)


class StorageService:
    """Permission-checked storage operations exposed to plugins."""

    def __init__(self, ctx: Any) -> None:
        self._ctx = ctx

    def _state(self) -> Any:
        return self._ctx._host.app.state.nyagallery

    @property
    def raw(self) -> GalleryStorage:
        self._ctx._require("write_assets")
        return self._state().storage

    @property
    def root(self) -> Path:
        self._ctx._require("read_assets")
        return self._state().storage.root

    def strategy_items(self) -> list[dict[str, object]]:
        self._ctx._require("read_assets")
        return storage_strategy_items(self._state().storage)

    def strategy_response(self) -> dict[str, object]:
        self._ctx._require("read_assets")
        return storage_strategy_response(self._state().storage)


class CredentialService:
    """Permission-checked platform config, proxy & credential context exposed to plugins."""

    def __init__(self, ctx: Any) -> None:
        self._ctx = ctx

    def _state(self) -> Any:
        return self._ctx._host.app.state.nyagallery

    @property
    def core_config(self) -> NyaGalleryConfig:
        self._ctx._require("read_config")
        return self._state().config

    def network_proxy(self, source: str) -> str | None:
        self._ctx._require("network")
        return network_proxy_for(self._state().config, source)

    @property
    def pixiv_login_sessions(self) -> dict[str, dict[str, object]]:
        self._ctx._require("credentials")
        return self._state().pixiv_login_sessions

    @property
    def pixiv_login_lock(self) -> threading.Lock:
        self._ctx._require("credentials")
        return self._state().pixiv_login_lock


class EventService:
    """Permission-checked event subscription & traced emission."""

    def __init__(self, ctx: Any) -> None:
        self._ctx = ctx

    def on(self, event: str, handler: Callable[[dict[str, Any]], None]) -> None:
        self._ctx.on(event, handler)

    def emit(self, event: str, payload: dict[str, Any], *, trace_id: str | None = None) -> str:
        self._ctx._require("events")
        enriched = dict(payload)
        enriched.setdefault("source_plugin", self._ctx.name)
        return emit_plugin_event(event, enriched, trace_id=trace_id)


class RouteService:
    """Permission-checked router factory and standard FastAPI auth dependencies."""

    DbSession = DbSession
    ApiPrincipal = ApiPrincipal
    ViewPrincipal = ViewPrincipal
    DownloadPrincipal = DownloadPrincipal
    EditTagsPrincipal = EditTagsPrincipal
    UploadPrincipal = UploadPrincipal
    DeleteRequestPrincipal = DeleteRequestPrincipal
    AdminPrincipal = AdminPrincipal
    DeveloperPrincipal = DeveloperPrincipal

    def __init__(self, ctx: Any) -> None:
        self._ctx = ctx

    def router(self, *, prefix: str = "", tags: list[str] | None = None) -> APIRouter:
        return self._ctx.router(prefix=prefix, tags=tags)

    def require_permission(self, permission: str):
        return require_permission(permission)

    @staticmethod
    def is_admin(principal: Principal) -> bool:
        return is_admin_principal(principal)

    @staticmethod
    def require_self_or_admin(username: str, principal: Principal) -> None:
        require_self_or_admin(username, principal)
