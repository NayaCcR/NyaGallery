#!/usr/bin/env python3
"""从 FastAPI 应用与 argparse 定义生成参考文档。

用法（在 docs/ 目录下执行）：

    python scripts/gen_reference.py           # 生成 / 覆盖 docs/reference/ 下的页面
    python scripts/gen_reference.py --check   # 只比对，不写文件；有过期内容时以 1 退出

数据来源是代码本身：HTTP API 来自 src/nyagallery/app.py 里 create_app() 装配出的
OpenAPI 文档，CLI 来自 src/nyagallery/cli.py 里 argparse 注册出的解析器。生成过程
在临时目录里完成，不会读写仓库的 storage 与数据库。
"""

from __future__ import annotations

import argparse
import os
import shutil
import sys
import tempfile
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
DOCS = ROOT / "docs"
API_DIR = DOCS / "reference" / "endpoints"
API_INDEX = DOCS / "reference" / "endpoints.md"
CLI_PATH = DOCS / "reference" / "cli.md"

METHOD_ORDER = ("get", "post", "put", "patch", "delete", "options", "head")

# 路由本身没有绑定 tag（只有 app.openapi_tags 声明了这五组），因此按路径前缀归类。
# 规则按顺序匹配，先具体后宽泛。
GROUPS: tuple[tuple[str, str, str, tuple[str, ...]], ...] = (
    (
        "auth",
        "认证与账户",
        "登录、登出、会话、API 令牌、用户与安全设置。",
        (
            "/api/auth",
            "/api/login",
            "/api/logout",
            "/api/password",
            "/api/me",
            "/api/user-preferences",
            "/api/notification-preferences",
            "/api/users",
            "/api/tokens",
            "/api/registration",
            "/api/security",
        ),
    ),
    (
        "upload",
        "上传与导入",
        "分片上传、直传、远程抓取与外部图床导入。",
        ("/api/upload", "/api/uploads", "/api/import", "/api/migration"),
    ),
    (
        "transcode",
        "转码任务",
        "预览图、缩略图与动图缓存的后台生成任务。",
        ("/api/transcode",),
    ),
    (
        "sharing",
        "分享与权限",
        "分享链接、短链、相册、可见性与权限组。",
        ("/api/share", "/api/share-links", "/api/short-links", "/api/access", "/s/"),
    ),
    (
        "sync",
        "来源同步",
        "Pixiv、X、Misskey、Fanbox 的同步任务与短链解析；这批路由多数由官方插件在启动时注册。",
        (
            "/api/sync",
            "/api/pixiv",
            "/api/pixiv-tokens",
            "/api/pixiv-cookies",
            "/api/x-tokens",
            "/api/misskey-tokens",
            "/api/fanbox-sessions",
        ),
    ),
    (
        "assets",
        "素材与检索",
        "素材元数据、媒体文件、检索、时间线与标签。",
        (
            "/api/assets",
            "/api/posts",
            "/api/timeline",
            "/api/search",
            "/api/img",
            "/api/tags",
            "/api/entities",
            "/api/virtual-folders",
            "/api/notifications",
            "/api/analytics",
            "/api/site",
            "/api/storage",
            "/api/rebuild",
            "/api/media",
        ),
    ),
    (
        "other",
        "其他接口",
        "健康检查、插件开关与开发者控制台等未归入上述分组的接口。",
        ("/api/plugins",),
    ),
)

HEADER_NOTE = "本页由 `docs/scripts/gen_reference.py` 从源码自动生成，请勿手工编辑；改动接口后重新运行该脚本。"

INSTALL_HINT = (
    "无法导入 nyagallery，请先在仓库根执行 `pip install -e .`（只需核心依赖，不需要 [media] 等 extras）。"
)


# ---------------------------------------------------------------------------
# 通用 Markdown 辅助
# ---------------------------------------------------------------------------


def cell(text: Any) -> str:
    """把任意文本压成一行，并转义表格竖线。"""
    if text is None:
        return ""
    line = " ".join(str(text).split())
    return line.replace("|", "\\|")


def code(value: Any) -> str:
    return f"`{cell(value)}`" if cell(value) else ""


def ref_name(ref: str) -> str:
    return ref.rsplit("/", 1)[-1]


def lookup_ref(ref: str, components: dict[str, Any]) -> dict[str, Any] | None:
    """按 JSON Pointer 在 components 里找目标（形如 #/components/schemas/AssetOut）。"""
    parts = [part for part in ref.lstrip("#/").split("/") if part]
    if parts and parts[0] == "components":
        parts = parts[1:]
    node: Any = components
    for part in parts:
        part = part.replace("~1", "/").replace("~0", "~")
        if not isinstance(node, dict):
            return None
        node = node.get(part)
    return node if isinstance(node, dict) else None


def resolve(schema: dict[str, Any] | None, components: dict[str, Any], depth: int = 0) -> dict[str, Any]:
    """把 $ref 展开一层（仅用于展示字段表，最多追两层以防递归）。"""
    if not schema or depth > 2:
        return schema or {}
    ref = schema.get("$ref")
    if not ref:
        return schema
    target = lookup_ref(ref, components)
    return resolve(target, components, depth + 1) if isinstance(target, dict) else schema


def schema_type(schema: dict[str, Any] | None) -> str:
    if not schema:
        return "any"
    if "$ref" in schema:
        return ref_name(schema["$ref"])
    if "anyOf" in schema:
        return " | ".join(sorted({schema_type(item) for item in schema["anyOf"]}))
    if "oneOf" in schema:
        return " | ".join(sorted({schema_type(item) for item in schema["oneOf"]}))
    kind = schema.get("type")
    if kind == "array":
        return f"{schema_type(schema.get('items'))}[]"
    if kind is None:
        if "properties" in schema:
            return "object"
        if "additionalProperties" in schema:
            return "map"
        return "any"
    if kind == "object" and "properties" in schema:
        return "object"
    fmt = schema.get("format")
    return f"{kind}({fmt})" if fmt else kind


def field_table(schema: dict[str, Any] | None, components: dict[str, Any]) -> list[str]:
    """渲染对象字段表；没有可展示字段时返回空列表。"""
    resolved = resolve(schema, components)
    properties = resolved.get("properties") or {}
    if not isinstance(properties, dict) or not properties:
        return []
    required = set(resolved.get("required") or ())
    rows = ["| 字段 | 类型 | 必填 | 说明 |", "| --- | --- | --- | --- |"]
    for name, sub in properties.items():
        if not isinstance(sub, dict):
            sub = {}
        sub_resolved = resolve(sub, components)
        rows.append(
            "| {name} | {type} | {required} | {desc} |".format(
                name=code(name),
                type=code(schema_type(sub)),
                required="是" if name in required else "否",
                desc=cell(sub_resolved.get("description") or sub.get("title") or ""),
            )
        )
    return rows


# ---------------------------------------------------------------------------
# OpenAPI 采集
# ---------------------------------------------------------------------------


def collect_openapi() -> dict[str, Any]:
    """在临时目录里装配应用并取出 OpenAPI 文档。"""
    tmp = Path(tempfile.mkdtemp(prefix="nyagallery-docs-"))
    app = None
    try:
        (tmp / "empty.toml").write_text("", encoding="utf-8")
        os.environ["NYAGALLERY_CONFIG"] = str(tmp / "empty.toml")
        os.environ["NYAGALLERY_STORAGE"] = str(tmp / "storage")
        os.environ["NYAGALLERY_DATABASE_URL"] = f"sqlite:///{(tmp / 'reference.db').as_posix()}"

        sys.path.insert(0, str(ROOT / "src"))
        try:
            from nyagallery.app import create_app  # noqa: PLC0415 - 需要先设好环境变量
        except ImportError as exc:
            raise SystemExit(INSTALL_HINT) from exc

        app = create_app(
            storage_root=str(tmp / "storage"),
            database_url=f"sqlite:///{(tmp / 'reference.db').as_posix()}",
            tag_catalog_path=str(tmp / "tags.json"),
        )
        return app.openapi()
    finally:
        # 清理是尽力而为：任何清理失败都不该盖住真正的错误（或已生成的结果）。
        app_state = getattr(getattr(app, "state", None), "nyagallery", None)
        if app_state is not None:
            host = getattr(app_state, "plugin_host", None)
            if host is not None:
                try:
                    host.stop_all()
                except Exception:  # noqa: BLE001 - 清理失败不影响产出
                    pass
            if getattr(app_state, "access_log_stop", None) is not None:
                app_state.access_log_stop.set()
            thread = getattr(app_state, "access_log_thread", None)
            if thread is not None:
                thread.join(timeout=2)
            engine = getattr(app_state, "engine", None)
            if engine is not None:
                engine.dispose()
        # 导入队列与缓存任务线程都是 daemon，进程退出时自动结束，无需额外等待。
        # Windows 上被打开着的 sqlite 文件删不掉，所以这里忽略删除失败。
        shutil.rmtree(tmp, ignore_errors=True)


def pick_group(path: str) -> str:
    """按路径前缀归类，前缀必须落在路径分段边界上。

    否则 ``/api/me`` 会误吞 ``/api/media/generate``（前者是后者的字符串前缀）。
    """
    for slug, _title, _desc, prefixes in GROUPS:
        for prefix in prefixes:
            base = prefix.rstrip("/")
            if path == base or path.startswith(base + "/"):
                return slug
    return "other"


def param_table(parameters: list[dict[str, Any]], components: dict[str, Any]) -> list[str]:
    if not parameters:
        return []
    rows = ["| 参数 | 位置 | 类型 | 必填 | 说明 |", "| --- | --- | --- | --- | --- |"]
    for parameter in parameters:
        if "$ref" in parameter:
            parameter = resolve(parameter, components)
        rows.append(
            "| {name} | {place} | {type} | {required} | {desc} |".format(
                name=code(parameter.get("name") or ""),
                place=cell(parameter.get("in") or ""),
                type=code(schema_type(parameter.get("schema"))),
                required="是" if parameter.get("required") else "否",
                desc=cell(parameter.get("description") or ""),
            )
        )
    return rows


def render_operation(
    method: str,
    path: str,
    operation: dict[str, Any],
    path_parameters: list[dict[str, Any]],
    components: dict[str, Any],
) -> list[str]:
    out = [f"## {method.upper()} {path}", ""]
    summary = " ".join(str(operation.get("summary") or "").split())
    if summary:
        out += [summary, ""]
    description = " ".join(str(operation.get("description") or "").split())
    if description and description != summary:
        out += [description, ""]
    if operation.get("deprecated"):
        out += ["已废弃：新接入请使用替代接口。", ""]

    parameters = list(path_parameters or []) + list(operation.get("parameters") or [])
    table = param_table(parameters, components)
    if table:
        out += ["**参数**", ""] + table + [""]

    body = operation.get("requestBody") or {}
    if "$ref" in body:
        body = resolve(body, components)
    for media_type, media in (body.get("content") or {}).items():
        schema = (media or {}).get("schema") or {}
        out += [f"**请求体**（`{media_type}`）", ""]
        table = field_table(schema, components)
        if table:
            out += table + [""]
        else:
            out += [f"结构：{code(schema_type(schema))}", ""]
        break

    responses = operation.get("responses") or {}
    if responses:
        rows = ["**响应**", "", "| 状态码 | 说明 | 结构 |", "| --- | --- | --- |"]
        for status in sorted(responses, key=lambda value: (not value.isdigit(), value)):
            response = responses[status] or {}
            if "$ref" in response:
                response = resolve(response, components)
            schema = {}
            for media in (response.get("content") or {}).values():
                schema = (media or {}).get("schema") or {}
                break
            rows.append(
                "| {status} | {desc} | {schema} |".format(
                    status=code(status),
                    desc=cell(response.get("description") or ""),
                    schema=code(schema_type(schema)) if schema else "",
                )
            )
        out += rows + [""]
    return out


def render_group_page(
    slug: str,
    title: str,
    description: str,
    operations: list[tuple[str, str, dict[str, Any], list[dict[str, Any]]]],
    components: dict[str, Any],
) -> str:
    lines = [
        "---",
        f'title: "API · {title}"',
        "outline: [2, 2]",
        # 生成页在版本库里不存在，关闭「在 GitHub 上编辑此页」以免指向 404。
        "editLink: false",
        # 生成页没有 git 历史，lastUpdated 会取到 Invalid Date，索性关掉。
        "lastUpdated: false",
        "---",
        "",
        f"# API · {title}",
        "",
        description,
        "",
        HEADER_NOTE,
        "",
        f"共 {len(operations)} 个接口。鉴权方式与通用约定见 [HTTP API 概述](/reference/api)。",
        "",
    ]
    for method, path, operation, path_parameters in operations:
        lines += render_operation(method, path, operation, path_parameters, components)
    while lines and lines[-1] == "":
        lines.pop()
    return "\n".join(lines) + "\n"


def render_index_page(entries: list[tuple[str, str, str, int]]) -> str:
    lines = [
        "---",
        'title: "API 接口索引"',
        "outline: [2, 3]",
        "editLink: false",
        "lastUpdated: false",
        "---",
        "",
        "# API 接口索引",
        "",
        "按用途拆分的接口清单，每页由源码里的路由定义生成。鉴权方式、错误格式与分页约定见 [HTTP API 概述](/reference/api)。",
        "",
        HEADER_NOTE,
        "",
        "| 分组 | 接口数 | 说明 |",
        "| --- | --- | --- |",
    ]
    for slug, title, description, count in entries:
        lines.append(f"| [{title}](/reference/endpoints/{slug}) | {count} | {cell(description)} |")
    lines.append("")
    lines.append("接口的机器可读版本由服务自身提供：运行 `nyagallery serve` 后访问 `/openapi.json`。")
    return "\n".join(lines) + "\n"


def build_api_pages(schema: dict[str, Any]) -> dict[Path, str]:
    components = (schema.get("components") or {}) if isinstance(schema.get("components"), dict) else {}
    buckets: dict[str, list[tuple[str, str, dict[str, Any], list[dict[str, Any]]]]] = {
        slug: [] for slug, _title, _desc, _prefixes in GROUPS
    }
    for path, item in sorted((schema.get("paths") or {}).items()):
        if not isinstance(item, dict):
            continue
        path_parameters = item.get("parameters") or []
        for method in METHOD_ORDER:
            operation = item.get(method)
            if not isinstance(operation, dict):
                continue
            buckets[pick_group(path)].append((method, path, operation, path_parameters))

    pages: dict[Path, str] = {}
    entries: list[tuple[str, str, str, int]] = []
    for slug, title, description, _prefixes in GROUPS:
        operations = buckets[slug]
        if not operations:
            continue
        pages[API_DIR / f"{slug}.md"] = render_group_page(slug, title, description, operations, components)
        entries.append((slug, title, description, len(operations)))
    pages[API_INDEX] = render_index_page(entries)
    return pages


# ---------------------------------------------------------------------------
# CLI 采集
# ---------------------------------------------------------------------------


class _Captured(Exception):
    pass


def collect_cli_parser() -> argparse.ArgumentParser:
    """拦截 parse_args，拿到完整构建好的解析器而不执行任何子命令。"""
    # 清掉上一个步骤留下的临时配置路径，避免导入过程读到已删除的目录。
    for key in ("NYAGALLERY_CONFIG", "NYAGALLERY_STORAGE", "NYAGALLERY_DATABASE_URL"):
        os.environ.pop(key, None)
    sys.path.insert(0, str(ROOT / "src"))
    try:
        import nyagallery.cli as cli_module  # noqa: PLC0415
    except ImportError as exc:
        raise SystemExit(INSTALL_HINT) from exc

    captured: dict[str, argparse.ArgumentParser] = {}
    original = argparse.ArgumentParser.parse_args

    def patched(self: argparse.ArgumentParser, args=None, namespace=None):  # noqa: ANN001
        captured["parser"] = self
        raise _Captured()

    argparse.ArgumentParser.parse_args = patched  # type: ignore[method-assign]
    try:
        cli_module.main([])
    except _Captured:
        pass
    finally:
        argparse.ArgumentParser.parse_args = original  # type: ignore[method-assign]
    if "parser" not in captured:
        raise RuntimeError("未能捕获 nyagallery 的 argparse 解析器")
    return captured["parser"]


def subparsers_of(parser: argparse.ArgumentParser) -> argparse._SubParsersAction:
    for action in parser._actions:
        if isinstance(action, argparse._SubParsersAction):
            return action
    raise RuntimeError("解析器没有子命令")


def command_help(subparsers: argparse._SubParsersAction) -> dict[str, str]:
    """add_parser 的 help 落在父级的 _ChoicesPseudoAction 上，子解析器自己没有。"""
    helps: dict[str, str] = {}
    for action in getattr(subparsers, "_choices_actions", []):
        helps[action.dest] = " ".join(str(action.help or "").split())
    return helps


def option_type(action: argparse.Action) -> str:
    if isinstance(action, (argparse._StoreTrueAction, argparse._StoreFalseAction, argparse._CountAction)):
        return "开关"
    if action.choices:
        return code(", ".join(str(choice) for choice in action.choices))
    if action.type is int:
        return code("int")
    if action.type is float:
        return code("float")
    return code("str")


def option_table(actions: list[argparse.Action]) -> list[str]:
    rows = ["| 选项 | 类型 | 默认值 | 说明 |", "| --- | --- | --- | --- |"]
    for action in actions:
        if isinstance(action, argparse._HelpAction) or isinstance(action, argparse._SubParsersAction):
            continue
        names = ", ".join(code(flag) for flag in action.option_strings) if action.option_strings else code(action.dest)
        default = action.default
        if isinstance(action, (argparse._StoreTrueAction, argparse._StoreFalseAction)):
            default = "false" if isinstance(action, argparse._StoreTrueAction) else "true"
        elif default is None or default == "":
            default = ""
        elif isinstance(default, (list, tuple)):
            default = ", ".join(str(item) for item in default)
        rows.append(
            "| {names} | {type} | {default} | {help} |".format(
                names=names,
                type=option_type(action),
                default=code(default) if default != "" else "",
                help=cell(action.help or ""),
            )
        )
    return rows


def build_cli_page(parser: argparse.ArgumentParser) -> str:
    global_actions = [action for action in parser._actions if not isinstance(action, argparse._SubParsersAction)]
    subparsers = subparsers_of(parser)
    helps = command_help(subparsers)
    commands = list(subparsers.choices.items())

    def usage_line(sub: argparse.ArgumentParser) -> str:
        text = sub.format_usage().strip()
        return text[len("usage: ") :] if text.startswith("usage: ") else text

    lines = [
        "---",
        'title: "CLI 命令"',
        "outline: [2, 2]",
        "editLink: false",
        "lastUpdated: false",
        "---",
        "",
        "# CLI 命令",
        "",
        "`nyagallery` 命令行的全部子命令与选项。安装方式见 [快速启动](/guide/quickstart)。",
        "",
        HEADER_NOTE,
        "",
        f"共 {len(commands)} 个子命令。所有子命令都接受下方的全局选项。",
        "",
        "## 全局选项",
        "",
        "```bash",
        f"{parser.prog} [全局选项] <命令> [命令选项]",
        "```",
        "",
    ]
    lines += option_table(global_actions) + [""]

    for name, sub in commands:
        lines += [f"## {name}", ""]
        help_text = helps.get(name, "")
        if help_text:
            lines += [cell(help_text), ""]
        lines += ["```bash", usage_line(sub), "```", ""]
        table = option_table(sub._actions)
        if len(table) > 2:
            lines += table + [""]
    while lines and lines[-1] == "":
        lines.pop()
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------------------
# 入口
# ---------------------------------------------------------------------------


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="生成 NyaGallery 文档站的参考页。")
    parser.add_argument("--check", action="store_true", help="只比对生成结果，不写文件；有差异时返回 1。")
    args = parser.parse_args(argv)

    files: dict[Path, str] = {}
    files[CLI_PATH] = build_cli_page(collect_cli_parser())
    files.update(build_api_pages(collect_openapi()))

    stale: list[Path] = []
    for path, content in sorted(files.items()):
        current = path.read_text(encoding="utf-8") if path.exists() else None
        if current == content:
            continue
        stale.append(path)
        if not args.check:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content, encoding="utf-8", newline="\n")

    if args.check:
        if stale:
            print("参考页已过期，请运行 python scripts/gen_reference.py 重新生成：")
            for path in stale:
                print(f"  - {path.relative_to(ROOT)}")
            return 1
        print(f"参考页已是最新（{len(files)} 个页面）。")
        return 0

    if stale:
        for path in stale:
            print(f"写入 {path.relative_to(ROOT)}")
    else:
        print(f"参考页已是最新（{len(files)} 个页面）。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())