---
layout: home

hero:
  name: NyaGallery
  text: 自托管插画图库
  tagline: 归档、浏览、搜索、打标签、同步。原图不可变，索引可重建。
  actions:
    - theme: brand
      text: 快速启动
      link: /guide/quickstart
    - theme: alt
      text: 生产部署
      link: /guide/deploy

features:
  - title: 归档优先
    details: 原图按不可变记录保存，metadata、媒体缓存和数据库索引都可以重建。
  - title: 面向插画工作流
    details: Pixiv 同步、多页作品、ugoira 缓存、来源标签、R-18/AI 内容偏好和隐藏标签族都是一等功能。
  - title: 自部署但预留扩展
    details: 本地可用 SQLite，规模变大时可换 PostgreSQL、Redis，并支持远端原图存储策略。
---

## 从这里开始

- **部署**：把 NyaGallery 跑在自己的服务器上，见[快速启动](/guide/quickstart)与[生产部署](/guide/deploy)。
- **配置**：TOML 字段、覆盖优先级和秘密管理，见[配置与解析规则](/guide/configuration)；完整字段与默认值以仓库里的 [`config.example.toml`](https://github.com/NyaCcR/NyaGallery/blob/main/config.example.toml) 为准。
- **使用**：上传、搜索、标签维护、日常维护流程，见[使用手册](/guide/usage)。
- **接入**：HTTP API、鉴权与权限模型，见[HTTP API](/reference/api)。

本站在版本 `0.2.0` 的代码基础上维护；仓库根目录的 [README](https://github.com/NyaCcR/NyaGallery/blob/main/README.md)（英文）与 [README_CN.md](https://github.com/NyaCcR/NyaGallery/blob/main/docs/README_CN.md)（中文）保留为 GitHub 上的项目首页。
