"""Official plugin: Migration & Import Jobs (local directory, NAS, URL list, S3, WebDAV)."""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path
import secrets
from typing import Any

from fastapi import HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select

from nyagallery.config import (
    DEFAULT_CONFIG_FILENAME,
    load_config,
    read_config_file_data,
    save_config_file,
)
from nyagallery.db import ImportJobModel, now_utc
from nyagallery.importer import (
    ImportConfigError,
    ImportRunner,
    SUPPORTED_SOURCES,
    retry_failed,
    validate_job_config,
)
from nyagallery.plugin_api import (
    AdminPrincipal,
    DbSession,
    PLUGIN_API_VERSION,
    import_job_to_dict,
)
from nyagallery.plugin_host import PluginContext, PluginInfo
from nyagallery.plugins import PluginManifest


class MigrationModeUpdate(BaseModel):
    metadata_mode: str = Field(pattern="^(file|database)$")


class ImportJobCreate(BaseModel):
    source_type: str = Field(default="url_list", min_length=1, max_length=40)
    source_config: dict[str, object] = Field(default_factory=dict)


class ImportJobAction(BaseModel):
    action: str = Field(pattern="^(pause|resume|retry_failed)$")


class MigrationPlugin:
    manifest = PluginManifest(
        name="official.migration",
        version="1.0.0",
        plugin_types=("extension", "adapter"),
        permissions=("routes", "events", "read_assets", "write_assets", "network", "read_config"),
        api_version=PLUGIN_API_VERSION,
    )
    info = PluginInfo(
        title="Migration & Import",
        description="Batch migration and import jobs from local directories, NAS mounts, URL lists, S3, and WebDAV.",
        official=True,
        provides_sections=("migration",),
        default_enabled=True,
    )

    def __init__(self) -> None:
        self._runner: ImportRunner | None = None
        self._ctx: PluginContext | None = None

    def setup(self, ctx: PluginContext) -> None:
        self._ctx = ctx
        router = ctx.routes.router()
        self._runner = ImportRunner(
            storage=ctx.storage.raw,
            session_factory=ctx.jobs.session_factory,
            catalog=ctx.assets.catalog,
            allowed_roots=lambda: ctx.credentials.core_config.imports.allowed_roots,
            max_file_bytes=lambda: ctx.credentials.core_config.imports.max_file_bytes,
            save_catalog=ctx.assets.save_catalog,
            schedule_transcode=lambda asset_key, job_id: ctx.jobs.schedule(
                None,
                ctx.assets.generate_cache_and_refresh,
                asset_key,
                job_id,
            ),
            emit=lambda event, payload: ctx.events.emit(event, payload),
        )
        ctx.provide("migration_provider", self._runner)

        @router.get("/api/migration/config")
        def api_migration_config(_principal: AdminPrincipal) -> dict[str, object]:
            cfg = ctx.credentials.core_config
            return {
                "metadata_mode": cfg.core.metadata_mode,
                "config_path": str(cfg.path or Path(DEFAULT_CONFIG_FILENAME)),
                "sources": ["Lsky Pro", "Chevereto", "Lychee", "EasyImg / EasyImage", "ImgURL", "NyaGallery v1"],
                "commands": {
                    "to_file": "nyagallery convert --from database --to file --output <sidecar> --confirm",
                    "to_database": "nyagallery convert --from file --to database --confirm",
                    "lsky": "nyagallery import <lsky.sqlite> --source-type lsky_pro --source-root <uploads> --output <staging> --confirm",
                },
            }

        @router.put("/api/migration/config")
        def api_update_migration_config(
            update: MigrationModeUpdate,
            request: Request,
            _principal: AdminPrincipal,
        ) -> dict[str, object]:
            cfg = ctx.credentials.core_config
            config_path = cfg.path or Path(DEFAULT_CONFIG_FILENAME)
            backup_path = config_path.with_name(config_path.name + ".bak")
            try:
                if config_path.exists():
                    backup_path.write_bytes(config_path.read_bytes())
                data = read_config_file_data(config_path)
                core = dict(data.get("core") or {})
                core["metadata_mode"] = update.metadata_mode
                data["core"] = core
                saved = save_config_file(data, config_path)
                reloaded = load_config(config_path)
            except (OSError, ValueError, TypeError) as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            request.app.state.nyagallery = replace(request.app.state.nyagallery, config=reloaded)
            return {
                "metadata_mode": reloaded.core.metadata_mode,
                "config_path": str(saved.path or config_path),
                "backup_path": str(backup_path) if backup_path.exists() else None,
                "restart_required": True,
            }

        @router.get("/api/import/config")
        def api_import_config(_principal: AdminPrincipal) -> dict[str, object]:
            cfg = ctx.credentials.core_config.imports
            return {
                "sources": sorted(SUPPORTED_SOURCES),
                "allowed_roots": list(cfg.allowed_roots),
                "max_file_bytes": cfg.max_file_bytes,
            }

        @router.get("/api/import/jobs")
        def api_import_jobs(db: DbSession, _principal: AdminPrincipal) -> dict[str, object]:
            rows = db.scalars(select(ImportJobModel).order_by(ImportJobModel.id.desc()).limit(100)).all()
            return {"items": [import_job_to_dict(row) for row in rows]}

        @router.post("/api/import/jobs")
        def api_create_import_job(
            payload: ImportJobCreate,
            db: DbSession,
            principal: AdminPrincipal,
        ) -> dict[str, object]:
            try:
                normalized = validate_job_config(
                    payload.source_type,
                    payload.source_config,
                    ctx.credentials.core_config.imports.allowed_roots,
                )
            except ImportConfigError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc
            row = ImportJobModel(
                job_id=f"import-{secrets.token_urlsafe(10)}",
                source_type=payload.source_type,
                source_config=normalized,
                owner_user_id=principal.user_id,
            )
            db.add(row)
            db.commit()
            db.refresh(row)
            if self._runner is not None:
                self._runner.notify()
            return import_job_to_dict(row)

        @router.post("/api/import/jobs/{job_id}/actions")
        def api_import_job_action(
            job_id: str,
            payload: ImportJobAction,
            db: DbSession,
            _principal: AdminPrincipal,
        ) -> dict[str, object]:
            row = db.scalar(select(ImportJobModel).where(ImportJobModel.job_id == job_id))
            if row is None:
                raise HTTPException(status_code=404, detail="import job not found")
            if payload.action == "pause" and row.status in {"running", "queued"}:
                row.status = "paused"
            elif payload.action == "resume" and row.status == "paused":
                row.status = "queued"
            elif payload.action == "retry_failed" and row.status in {"failed", "succeeded"} and row.failed_indices:
                retry_failed(db, row)
            else:
                raise HTTPException(status_code=409, detail=f"cannot {payload.action} import job in {row.status} state")
            row.updated_at = now_utc()
            db.commit()
            if self._runner is not None:
                self._runner.notify()
            return import_job_to_dict(row)

        @router.delete("/api/import/jobs/{job_id}")
        def api_delete_import_job(job_id: str, db: DbSession, _principal: AdminPrincipal) -> dict[str, object]:
            row = db.scalar(select(ImportJobModel).where(ImportJobModel.job_id == job_id))
            if row is None:
                raise HTTPException(status_code=404, detail="import job not found")
            if row.status == "running":
                raise HTTPException(status_code=409, detail="pause the job before deleting it")
            db.delete(row)
            db.commit()
            return {"job_id": job_id, "deleted": True}

    def start(self) -> None:
        if self._runner is not None:
            self._runner.start()
        if self._ctx is not None:
            self._ctx.logger.info("official.migration worker started")

    def stop(self) -> None:
        if self._runner is not None:
            self._runner.stop()
        if self._ctx is not None:
            self._ctx.logger.info("official.migration worker stopped")


plugin: Any = MigrationPlugin()
