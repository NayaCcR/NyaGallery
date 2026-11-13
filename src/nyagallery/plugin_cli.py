"""Developer CLI toolchain for NyaGallery plugins (`nyagallery plugin init|check|test|dev`)."""

from __future__ import annotations

import ast
import asyncio
import json
import re
import shutil
import tempfile
import time
from pathlib import Path
from typing import Any

from fastapi import FastAPI
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from nyagallery.config import NyaGalleryConfig
from nyagallery.db import init_database
from nyagallery.plugin_api import PLUGIN_API_VERSION
from nyagallery.plugin_host import KNOWN_PERMISSIONS, PluginHost
from nyagallery.plugins import PluginManifest
from nyagallery.storage import GalleryStorage
from nyagallery.tags import TagCatalog

PLUGIN_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{1,62}$")
FORBIDDEN_IMPORTS = frozenset({"nyagallery.app"})


def init_plugin_scaffold(
    name: str,
    *,
    plugin_type: str = "extension",
    target_dir: str | Path | None = None,
    title: str | None = None,
) -> Path:
    normalized = (name or "").strip().lower()
    if not PLUGIN_NAME_RE.match(normalized):
        raise ValueError("plugin name must match ^[a-z0-9][a-z0-9._-]{1,62}$")
    if normalized.startswith("official."):
        raise ValueError("the official. namespace is reserved for built-in official plugins")
    base = Path(target_dir).expanduser() if target_dir else Path.cwd()
    folder = base / normalized
    if folder.exists():
        raise FileExistsError(f"target folder already exists: {folder}")
    folder.mkdir(parents=True, exist_ok=True)

    display_title = (title or normalized.replace("-", " ").replace("_", " ").title()).strip()
    manifest_payload = {
        "name": normalized,
        "version": "0.1.0",
        "api_version": PLUGIN_API_VERSION,
        "plugin_types": [plugin_type],
        "permissions": ["routes", "events", "read_assets"],
        "dependencies": [],
        "entry": "plugin.py",
        "title": display_title,
        "description": f"{display_title} plugin for NyaGallery.",
    }
    (folder / "plugin.json").write_text(
        json.dumps(manifest_payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    plugin_source = f'''"""NyaGallery third-party plugin: {display_title}."""

from __future__ import annotations

from nyagallery.plugin_api import PLUGIN_API_VERSION
from nyagallery.plugin_host import PluginContext, PluginInfo
from nyagallery.plugins import PluginManifest


class DemoPlugin:
    manifest = PluginManifest(
        name={normalized!r},
        version="0.1.0",
        plugin_types=({plugin_type!r},),
        permissions=("routes", "events", "read_assets"),
        api_version=PLUGIN_API_VERSION,
    )
    info = PluginInfo(
        title={display_title!r},
        description={f"{display_title} plugin for NyaGallery."!r},
    )

    def __init__(self) -> None:
        self._ctx: PluginContext | None = None
        self._seen_events: int = 0

    def setup(self, ctx: PluginContext) -> None:
        self._ctx = ctx
        router = ctx.routes.router()

        @router.get("/ping")
        def ping() -> dict[str, object]:
            return {{
                "ok": True,
                "plugin": self.manifest.name,
                "api_version": ctx.api_version,
                "seen_events": self._seen_events,
            }}

        def on_asset_created(payload: dict[str, object]) -> None:
            self._seen_events += 1
            ctx.logger.info(
                "observed asset.created: %s",
                payload.get("asset_key"),
                trace_id=str(payload.get("trace_id") or ""),
            )

        ctx.events.on("asset.created", on_asset_created)

    def start(self) -> None:
        if self._ctx is not None:
            self._ctx.logger.info("plugin started")

    def stop(self) -> None:
        if self._ctx is not None:
            self._ctx.logger.info("plugin stopped")


plugin = DemoPlugin()
'''
    (folder / "plugin.py").write_text(plugin_source, encoding="utf-8")
    (folder / "README.md").write_text(
        f"# {display_title}\n\n"
        f"- Plugin ID: `{normalized}`\n"
        f"- Plugin API: `{PLUGIN_API_VERSION}`\n\n"
        "## Quick verification\n\n"
        f"```bash\nnyagallery plugin check {folder.name}\nnyagallery plugin test {folder.name}\n```\n",
        encoding="utf-8",
    )
    return folder


def _scan_forbidden_usage(py_file: Path) -> list[str]:
    issues: list[str] = []
    try:
        tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
    except SyntaxError as exc:
        return [f"{py_file.name}: syntax error at line {exc.lineno}: {exc.msg}"]
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name in FORBIDDEN_IMPORTS or alias.name.startswith("nyagallery.app."):
                    issues.append(
                        f"{py_file.name}:{node.lineno}: forbidden private import `{alias.name}` (use `nyagallery.plugin_api` instead)"
                    )
        elif isinstance(node, ast.ImportFrom):
            mod = node.module or ""
            if mod in FORBIDDEN_IMPORTS or mod.startswith("nyagallery.app."):
                issues.append(
                    f"{py_file.name}:{node.lineno}: forbidden private import from `{mod}` (use `nyagallery.plugin_api` instead)"
                )
        elif isinstance(node, ast.Attribute) and node.attr in {"app_state", "_host"}:
            issues.append(
                f"{py_file.name}:{node.lineno}: avoid private attribute `.{node.attr}`; use SDK services on `ctx`"
            )
    return issues


def check_plugin(plugin_path: str | Path, *, core_version: str = "0.2.0") -> dict[str, Any]:
    folder = Path(plugin_path).expanduser().resolve()
    errors: list[str] = []
    warnings: list[str] = []
    manifest_dict: dict[str, Any] | None = None

    if not folder.is_dir():
        return {"ok": False, "path": str(folder), "errors": [f"plugin directory not found: {folder}"], "warnings": []}

    manifest_path = folder / "plugin.json"
    if not manifest_path.is_file():
        errors.append("missing plugin.json")
        return {"ok": False, "path": str(folder), "errors": errors, "warnings": warnings}

    try:
        raw = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest = PluginManifest.from_dict(raw)
        unknown = set(manifest.permissions) - KNOWN_PERMISSIONS
        if unknown:
            errors.append(f"unknown permissions: {sorted(unknown)}")
        if manifest.name.startswith("official."):
            errors.append("the official. namespace is reserved")
        manifest.validate(core_version=core_version, granted_permissions=set(KNOWN_PERMISSIONS))
        manifest_dict = manifest.to_dict()
    except Exception as exc:
        errors.append(f"manifest validation failed: {exc}")
        return {"ok": False, "path": str(folder), "errors": errors, "warnings": warnings}

    entry = str(raw.get("entry") or "plugin.py")
    entry_path = (folder / entry).resolve()
    if folder not in entry_path.parents or not entry_path.is_file():
        errors.append(f"entry file missing or outside plugin directory: {entry}")
    else:
        for py_file in sorted(folder.rglob("*.py")):
            errors.extend(_scan_forbidden_usage(py_file))

    return {
        "ok": len(errors) == 0,
        "path": str(folder),
        "manifest": manifest_dict,
        "errors": errors,
        "warnings": warnings,
    }


async def _asgi_get(app: FastAPI, path: str) -> tuple[int, bytes]:
    body = bytearray()
    status = 500

    async def receive() -> dict[str, Any]:
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message: dict[str, Any]) -> None:
        nonlocal status
        if message["type"] == "http.response.start":
            status = int(message["status"])
        elif message["type"] == "http.response.body":
            body.extend(message.get("body", b""))

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode("ascii"),
        "query_string": b"",
        "headers": [(b"host", b"testserver")],
        "client": ("127.0.0.1", 12345),
        "server": ("testserver", 80),
    }
    await app(scope, receive, send)
    return status, bytes(body)


def test_plugin_contract(plugin_path: str | Path, *, core_version: str = "0.2.0") -> dict[str, Any]:
    """Run an end-to-end sandbox contract test against a third-party plugin folder."""
    check = check_plugin(plugin_path, core_version=core_version)
    if not check["ok"]:
        return {"ok": False, "checks": [], "errors": check["errors"]}

    src_folder = Path(plugin_path).expanduser().resolve()
    checks: list[dict[str, Any]] = []
    errors: list[str] = []

    with tempfile.TemporaryDirectory(prefix="nyagallery-plugin-test-") as tmp:
        root = Path(tmp)
        storage = GalleryStorage(root / "storage")
        storage.ensure()
        plugins_dir = storage.root / "plugins"
        plugins_dir.mkdir(parents=True, exist_ok=True)
        shutil.copytree(src_folder, plugins_dir / src_folder.name)

        engine = create_engine(f"sqlite:///{(root / 'test.db').as_posix()}")
        init_database(engine)
        session_factory = sessionmaker(bind=engine, expire_on_commit=False)

        class _SandboxState:
            def __init__(self) -> None:
                self.storage = storage
                self.catalog = TagCatalog.default()
                self.session_factory = session_factory
                self.config = NyaGalleryConfig()
                self.post_store = None
                self.pixiv_login_sessions: dict[str, dict[str, object]] = {}

        sandbox_app = FastAPI(version=core_version)
        sandbox_app.state.nyagallery = _SandboxState()
        host = PluginHost(
            sandbox_app,
            core_version=core_version,
            state_path=plugins_dir / "state.json",
            plugins_dir=plugins_dir,
        )
        host.load_third_party()
        host.mount_routes()
        host.restore()

        plugin_name = str(check["manifest"]["name"])
        try:
            snap = {item["name"]: item for item in host.snapshot()}
            if plugin_name not in snap or snap[plugin_name].get("error"):
                errors.append(f"load failed: {snap.get(plugin_name, {}).get('error', 'not discovered')}")
                return {"ok": False, "checks": checks, "errors": errors}
            checks.append({"name": "load", "ok": True})

            if host.is_enabled(plugin_name):
                errors.append("third-party plugin must start disabled by default")
            else:
                checks.append({"name": "default_disabled", "ok": True})

            host.enable(plugin_name)
            checks.append({"name": "enable", "ok": host.is_enabled(plugin_name)})

            # Test first GET route if any route was registered
            loaded = host._loaded[plugin_name]
            first_get: str | None = None
            if loaded.sub_app is not None:
                for route in loaded.sub_app.routes:
                    methods = getattr(route, "methods", set()) or set()
                    route_path = getattr(route, "path", "")
                    if "GET" in methods and "{" not in route_path and route_path.startswith("/api/plugins/"):
                        first_get = route_path
                        break
            if first_get:
                code_enabled, _ = asyncio.run(_asgi_get(sandbox_app, first_get))
                if code_enabled >= 500 or code_enabled == 404:
                    errors.append(f"GET {first_get} while enabled returned unexpected status {code_enabled}")
                else:
                    checks.append({"name": f"route_enabled:{first_get}", "ok": True, "status": code_enabled})

            host.emit("asset.created", {"asset_key": "contract-test-asset"})
            checks.append({"name": "event_emit", "ok": True})

            host.reload(plugin_name)
            checks.append({"name": "hot_reload", "ok": host.is_enabled(plugin_name)})

            host.disable(plugin_name)
            if first_get:
                code_disabled, _ = asyncio.run(_asgi_get(sandbox_app, first_get))
                if code_disabled != 404:
                    errors.append(f"GET {first_get} while disabled returned {code_disabled}, expected 404")
                else:
                    checks.append({"name": f"route_disabled:{first_get}", "ok": True, "status": code_disabled})
            checks.append({"name": "disable", "ok": not host.is_enabled(plugin_name)})

            host.unload(plugin_name)
            checks.append({"name": "hot_unload", "ok": plugin_name not in host._loaded})
        except Exception as exc:
            errors.append(f"contract test exception: {type(exc).__name__}: {exc}")
        finally:
            host.stop_all()
            engine.dispose()

    return {
        "ok": len(errors) == 0,
        "plugin": plugin_name,
        "checks": checks,
        "errors": errors,
    }


def _folder_fingerprint(folder: Path) -> dict[str, float]:
    return {
        str(path.relative_to(folder)): path.stat().st_mtime
        for path in sorted(folder.rglob("*"))
        if path.is_file() and "__pycache__" not in path.parts
    }


def dev_plugin_loop(plugin_path: str | Path, *, interval: float = 1.0, once: bool = False) -> int:
    folder = Path(plugin_path).expanduser().resolve()
    last_state: dict[str, float] | None = None
    while True:
        current = _folder_fingerprint(folder) if folder.is_dir() else {}
        if last_state is None or current != last_state:
            last_state = current
            result = test_plugin_contract(folder)
            print(json.dumps(result, ensure_ascii=False, indent=2), flush=True)
            if once:
                return 0 if result["ok"] else 1
        if once:
            return 0
        try:
            time.sleep(max(0.25, interval))
        except KeyboardInterrupt:
            return 0
