"""Official plugin: Media Transcoding (AVIF/WebP preview, thumbnails, Ugoira)."""

from __future__ import annotations

from nyagallery.plugin_api import PLUGIN_API_VERSION, run_builtin_transcode_job
from nyagallery.plugin_host import PluginContext, PluginInfo
from nyagallery.plugins import PluginManifest


class TranscodePlugin:
    manifest = PluginManifest(
        name="official.transcode",
        version="1.0.0",
        plugin_types=("transcode",),
        permissions=("write_assets", "events"),
        api_version=PLUGIN_API_VERSION,
    )
    info = PluginInfo(
        title="Media Transcode",
        description="Generates AVIF/WebP previews, thumbnails, and animated Ugoira caches asynchronously. Disable to serve originals directly.",
        official=True,
        provides_sections=(),
        default_enabled=True,
    )

    def __init__(self) -> None:
        self._ctx: PluginContext | None = None

    def setup(self, ctx: PluginContext) -> None:
        self._ctx = ctx
        ctx.provide("transcode_provider", run_builtin_transcode_job)

    def start(self) -> None:
        if self._ctx is not None:
            self._ctx.logger.info("official.transcode enabled")

    def stop(self) -> None:
        if self._ctx is not None:
            self._ctx.logger.info("official.transcode disabled; core will skip transcode jobs")


plugin = TranscodePlugin()
