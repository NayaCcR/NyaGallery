"""Stdin/stdout JSON-RPC host bridge for NyaGallery v2 Python plugins."""
from __future__ import annotations

import importlib.util
import json
import sys
from typing import Any

from nyagallery_sdk import ArtworkRecord, PluginContext, PostRecord


def _serialize_item(item: Any) -> dict[str, Any]:
    if hasattr(item, "to_dict"):
        return item.to_dict()
    if isinstance(item, dict):
        return item
    raise TypeError(f"unsupported plugin return item: {type(item)!r}")


def _load_module(entry_path: str) -> Any:
    spec = importlib.util.spec_from_file_location("nyagallery_plugin_entry", entry_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load plugin entry: {entry_path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def main() -> int:
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "missing plugin entry path"}))
        return 1
    entry_path = sys.argv[1]
    raw_req = sys.stdin.read()
    req = json.loads(raw_req) if raw_req.strip() else {}
    ctx = PluginContext(req)
    action = str(req.get("action") or "health")
    payload = dict(req.get("payload") or {})

    try:
        mod = _load_module(entry_path)
        if action == "health":
            res = {"ok": True, "result": {"status": "ok"}, "logs": ctx.logs}
        elif action in ("scrape", "preview"):
            fn = getattr(mod, action, None) or getattr(mod, "scrape", None)
            if fn is None:
                raise RuntimeError(f"plugin {entry_path} does not define scrape() or preview()")
            out = fn(ctx, str(payload.get("target") or ""), payload)
            artworks: list[dict[str, Any]] = []
            posts: list[dict[str, Any]] = []
            if isinstance(out, dict):
                artworks = [_serialize_item(x) for x in out.get("artworks", ())]
                posts = [_serialize_item(x) for x in out.get("posts", ())]
            elif isinstance(out, (list, tuple)):
                for item in out:
                    if isinstance(item, PostRecord):
                        posts.append(item.to_dict())
                    elif isinstance(item, ArtworkRecord):
                        artworks.append(item.to_dict())
                    elif isinstance(item, dict):
                        artworks.append(item)
            elif isinstance(out, ArtworkRecord):
                artworks.append(out.to_dict())
            elif isinstance(out, PostRecord):
                posts.append(out.to_dict())
            res = {"ok": True, "artworks": artworks, "posts": posts, "logs": ctx.logs}
        elif action == "service":
            fn = getattr(mod, "handle_service", None)
            if fn is None:
                raise RuntimeError(f"plugin {entry_path} does not define handle_service()")
            result = fn(ctx, str(req.get("capability") or ""), payload)
            res = {"ok": True, "result": result, "logs": ctx.logs}
        elif action == "event":
            fn = getattr(mod, "on_event", None)
            if fn is not None:
                fn(ctx, str(req.get("event") or ""), payload)
            res = {"ok": True, "result": {"handled": fn is not None}, "logs": ctx.logs}
        else:
            raise RuntimeError(f"unknown action: {action}")
        print(json.dumps(res, ensure_ascii=False))
        return 0
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc), "logs": ctx.logs}, ensure_ascii=False))
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
