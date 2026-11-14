"""Official plugin: In-app Notifications (mentions, likes, and task alerts)."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Annotated

from fastapi import HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from nyagallery.db import NotificationModel
from nyagallery.plugin_api import DbSession, PLUGIN_API_VERSION, ViewPrincipal
from nyagallery.plugin_host import PluginContext, PluginInfo
from nyagallery.plugins import PluginManifest


class NotificationReadRequest(BaseModel):
    notification_ids: list[int] = Field(default_factory=list)


class NotificationsPlugin:
    manifest = PluginManifest(
        name="official.notifications",
        version="1.0.0",
        plugin_types=("notify",),
        permissions=("routes", "events", "notify"),
        api_version=PLUGIN_API_VERSION,
    )
    info = PluginInfo(
        title="In-App Notifications",
        description="Delivers mention, like, and background job notifications in the header menu.",
        official=True,
        provides_sections=(),
        default_enabled=True,
    )

    def __init__(self) -> None:
        self._ctx: PluginContext | None = None

    def setup(self, ctx: PluginContext) -> None:
        self._ctx = ctx
        router = ctx.routes.router()
        ctx.provide("notification_provider", self)

        @router.get("/api/notifications")
        def api_notifications(
            db: DbSession,
            principal: ViewPrincipal,
            limit: Annotated[int, Query(ge=1, le=100)] = 50,
            offset: Annotated[int, Query(ge=0)] = 0,
            unread_only: bool = False,
        ) -> dict[str, object]:
            if principal.user_id is None:
                raise HTTPException(status_code=401, detail="login required")
            query = select(NotificationModel).where(NotificationModel.recipient_user_id == principal.user_id)
            if unread_only:
                query = query.where(NotificationModel.read_at.is_(None))
            rows = db.scalars(
                query.order_by(NotificationModel.created_at.desc(), NotificationModel.id.desc())
                .offset(offset)
                .limit(limit)
            ).all()
            unread = (
                db.scalar(
                    select(func.count(NotificationModel.id)).where(
                        NotificationModel.recipient_user_id == principal.user_id,
                        NotificationModel.read_at.is_(None),
                    )
                )
                or 0
            )
            return {
                "items": [
                    {
                        "id": row.id,
                        "kind": row.kind,
                        "asset_key": row.asset_key,
                        "comment_id": row.comment_id,
                        "message": row.message,
                        "read_at": row.read_at,
                        "created_at": row.created_at,
                        "actor_user_id": row.actor_user_id,
                    }
                    for row in rows
                ],
                "unread_count": unread,
                "limit": limit,
                "offset": offset,
            }

        @router.post("/api/notifications/read")
        def api_mark_notifications_read(
            payload: NotificationReadRequest,
            db: DbSession,
            principal: ViewPrincipal,
        ) -> dict[str, object]:
            if principal.user_id is None:
                raise HTTPException(status_code=401, detail="login required")
            query = select(NotificationModel).where(
                NotificationModel.recipient_user_id == principal.user_id,
                NotificationModel.read_at.is_(None),
            )
            if payload.notification_ids:
                query = query.where(NotificationModel.id.in_(payload.notification_ids))
            rows = db.scalars(query).all()
            now = datetime.now(timezone.utc)
            for row in rows:
                row.read_at = now
            db.commit()
            return {"marked": len(rows)}

        def on_import_finished(payload: dict[str, object]) -> None:
            ctx.logger.info(
                "import finished job=%s status=%s",
                payload.get("job_id"),
                payload.get("status"),
                trace_id=str(payload.get("trace_id") or ""),
            )

        ctx.events.on("import.finished", on_import_finished)

    def start(self) -> None:
        if self._ctx is not None:
            self._ctx.logger.info("official.notifications enabled")

    def stop(self) -> None:
        if self._ctx is not None:
            self._ctx.logger.info("official.notifications disabled")


plugin = NotificationsPlugin()
