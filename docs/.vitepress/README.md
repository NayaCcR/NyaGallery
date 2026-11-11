# 文档站维护说明

这个目录是文档站的构建配置，站点内容就是 `docs/` 下的 Markdown 文件本身。改文档不需要动这里。

## 命令

从 `docs/` 目录运行（脚本定义在 `docs/package.json`）：

```bash
pnpm install             # 首次
pnpm run docs:gen        # 只重新生成参考页
pnpm run docs:gen:check  # 只比对参考页是否过期，过期时退出码为 1
pnpm run docs:dev        # 本地预览，默认 http://localhost:5173
pnpm run docs:build      # 构建，产物在 .vitepress/dist/
pnpm run docs:preview    # 预览构建产物
```

`docs:dev` 与 `docs:build` 都会先跑 `docs:gen`，所以改了接口或命令行之后直接构建即可，不必手动生成。

Node 版本要求见 `package.json` 的 `engines`，与 `frontend/package.json` 保持一致。

参考页的生成需要能 import 后端包，因此本地要先安装一次：

```bash
cd ..                    # 回到仓库根
pip install -e .         # 只装核心依赖，不需要 [media] 等 extras
```

## 参考页是怎么来的

`docs/reference/endpoints/*.md` 与 `docs/reference/cli.md` 由 `docs/scripts/gen_reference.py` 从源码生成，**不要手工编辑**，改动会在下次构建时被覆盖。

- HTTP API：脚本在临时目录里装配 `src/nyagallery/app.py` 的 `create_app()`，取出它自带的 OpenAPI 文档。路由本身没有绑定 tag，所以脚本按路径前缀把接口分成认证、上传、转码、分享、来源同步、素材六组，剩下的落到「其他」。分组规则写在 `docs/scripts/gen_reference.py` 的 `GROUPS` 里，前缀按路径分段匹配（`/api/me` 不会吞掉 `/api/media/...`）。
- CLI：脚本拦截 `src/nyagallery/cli.py` 里 `argparse` 的 `parse_args`，拿到完整构建好的解析器，逐个渲染子命令与选项，不执行任何命令。

生成过程只读源码、只写临时目录，不会碰仓库的 `storage/` 与数据库。

生成物建议留在工作区、不进版本库（构建时按需再生，接口变了自然跟着变）。`.gitignore` 的维护归仓库维护者，需要补上这三行：

```gitignore
docs/reference/endpoints/
docs/reference/endpoints.md
docs/reference/cli.md
```

不补也能用，只是每次构建后 `git status` 会多出三个未跟踪项。

## URL 与文件名的关系

站点根是 `docs/`，站内 URL 由 `config.mts` 的 `rewrites` 决定，Markdown 文件本身的路径和文件名没有改动。例如 `docs/QUICKSTART_CN.md` 对外是 `/guide/quickstart`。新增文档时，要么在 `rewrites` 里加一条映射，要么直接把文件放到目标子目录（例如 `docs/reference/`），两条路可以混用。

`base` 固定为 `/NyaGallery/`，与仓库名绑定。仓库改名或迁到用户站时，这里要同步改，否则静态资源会全部 404。

## 被排除的文件

`config.mts` 的 `srcExclude` 里有四项：

- `local/**` —— 本地规划与施工提示词（`local/ROADMAP.md`、`local/docsite-prompt.md`），不对外发布，整个目录已被 `.gitignore` 排除。
- `README_CN.md` —— 中文首页，面向 GitHub 仓库页，与站点首页重复。
- `**/.vitepress/**` —— 构建配置目录自身不是内容（本文件只是维护说明）。
- `**/node_modules/**`

死链检查是开着的（`ignoreDeadLinks: false`），所以被排除的文件**不能**被站内其它页面链接，构建会直接失败。站外文件（仓库根 `README.md`、`frontend/README.md`、`config.example.toml`）一律用 GitHub 绝对地址引用，这样在 GitHub 上直接读 Markdown 时链接同样有效。

## 部署

`.github/workflows/docs.yml`：push 到 `main` 且改动涉及 `docs/**` 时构建，PR 上只构建不部署，构建产物通过 GitHub Pages 发布。首次部署前需要在仓库 Settings → Pages 里把 Source 设为 GitHub Actions。
