import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vitepress'

// 版本号取自仓库根的 pyproject.toml。脚本都在 docs/ 下运行，因此先看上一级；
// 找不到就退回 'dev'，不让构建因为一个展示用文案而失败。
function readAppVersion(): string {
  const candidates = [
    resolve(process.cwd(), '..', 'pyproject.toml'),
    resolve(process.cwd(), 'pyproject.toml')
  ]
  for (const file of candidates) {
    if (!existsSync(file)) continue
    const matched = /^version = "(.+)"$/m.exec(readFileSync(file, 'utf8'))
    if (matched) return matched[1]
  }
  return 'dev'
}

const version = readAppVersion()
const repo = 'https://github.com/NyaCcR/NyaGallery'
const siteBase = '/NyaGallery/'

export default defineConfig({
  title: 'NyaGallery',
  description: '自托管插画图库：部署、使用、配置与开发文档。',
  lang: 'zh-CN',
  base: siteBase,
  srcExclude: [
    // 本地规划文件与面向 GitHub 仓库页的中文首页，都不进站点。
    'local/**',
    'README_CN.md',
    // 站点配置目录自身不是内容（里面的 README.md 只是维护说明）。
    '**/.vitepress/**',
    '**/node_modules/**'
  ],
  lastUpdated: true,
  ignoreDeadLinks: false,
  sitemap: {
    hostname: 'https://nayaccr.github.io/NyaGallery/'
  },
  rewrites: {
    'QUICKSTART_CN.md': 'guide/quickstart.md',
    'PRODUCTION_DEPLOYMENT_CN.md': 'guide/deploy.md',
    'CONFIGURATION_CN.md': 'guide/configuration.md',
    'USAGE_CN.md': 'guide/usage.md',
    'API_CN.md': 'reference/api.md',
    'DATA_CONTRACT_CN.md': 'reference/data-contract.md',
    'summary.md': 'internals/architecture.md',
    'DEVELOPMENT_CN.md': 'internals/development.md',
    'READMORE_CN.md': 'internals/readmore.md'
  },
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' }]
  ],
  themeConfig: {
    logo: '/logo.svg',
    nav: [
      { text: '指南', link: '/guide/quickstart' },
      { text: '参考', link: '/reference/api' },
      { text: '内部', link: '/internals/architecture' },
      { text: 'English', link: `${repo}/blob/main/README.md` }
    ],
    sidebar: [
      {
        text: '指南',
        items: [
          { text: '快速启动', link: '/guide/quickstart' },
          { text: '生产部署', link: '/guide/deploy' },
          { text: '配置与解析规则', link: '/guide/configuration' },
          { text: '使用手册', link: '/guide/usage' }
        ]
      },
      {
        text: '参考',
        items: [
          { text: 'HTTP API', link: '/reference/api' },
          { text: 'API 接口索引', link: '/reference/endpoints' },
          { text: 'CLI 命令', link: '/reference/cli' },
          { text: '数据契约', link: '/reference/data-contract' }
        ]
      },
      {
        text: '内部',
        items: [
          { text: '实现总结', link: '/internals/architecture' },
          { text: '开发指南', link: '/internals/development' },
          { text: '完整后端说明', link: '/internals/readmore' }
        ]
      }
    ],
    outline: { label: '本页目录', level: [2, 3] },
    search: {
      provider: 'local',
      options: {
        translations: {
          button: { buttonText: '搜索文档', buttonAriaLabel: '搜索文档' },
          modal: {
            displayDetails: '显示详细列表',
            resetButtonTitle: '清除查询条件',
            noResultsText: '没有找到结果',
            footer: {
              selectText: '选择',
              navigateText: '切换',
              closeText: '关闭'
            }
          }
        }
      }
    },
    editLink: {
      pattern: `${repo}/edit/main/docs/:path`,
      text: '在 GitHub 上编辑此页'
    },
    lastUpdated: {
      text: '最后更新',
      formatOptions: { dateStyle: 'short', timeStyle: 'short' }
    },
    docFooter: { prev: '上一篇', next: '下一篇' },
    darkModeSwitchLabel: '外观',
    sidebarMenuLabel: '目录',
    returnToTopLabel: '回到顶部',
    footer: {
      message: `对应 NyaGallery ${version}`,
      copyright: 'MIT'
    }
  }
})
