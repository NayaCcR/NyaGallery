import { BookOpen, Code2, Image, Keyboard, Search, ShieldCheck, Sparkles } from "lucide-react";
import { Badge, Card, CardContent } from "@nayaccr/ui";
import { Page, PageHeading } from "@/components/layout/page";

function CodePill({ children }: { children: string }) {
  return (
    <code className="rounded-md border border-border/80 bg-muted/60 px-1.5 py-0.5 font-mono text-[11.5px] text-foreground">
      {children}
    </code>
  );
}

export function FaqPage() {
  const origin = typeof window !== "undefined" ? window.location.origin : "http://localhost:8080";

  return (
    <Page width="narrow">
      <PageHeading
        icon={<BookOpen className="h-5 w-5" />}
        title="使用帮助与检索语法"
        description="Booru 标签语法、自然语言检索、图床直出 API 与常用快捷键一览。"
      />

      <div className="space-y-4">
        <Card className="border-border/80 bg-card/90">
          <CardContent className="space-y-3 p-5">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Search className="h-4 w-4 text-primary" />
              Booru 标签检索语法
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              画廊与时间线搜索框均支持标准的 Booru 组合查询，多个条件之间用空格分隔（逻辑与）：
            </p>
            <div className="grid gap-2 text-xs sm:grid-cols-2">
              <div className="rounded-xl border border-border/75 bg-muted/25 p-3">
                <div className="font-medium text-foreground">包含标签 / 命名空间</div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  <CodePill>artist:wlop</CodePill>
                  <CodePill>character:miku</CodePill>
                  <CodePill>source:pixiv</CodePill>
                </div>
              </div>
              <div className="rounded-xl border border-border/75 bg-muted/25 p-3">
                <div className="font-medium text-foreground">排除特定标签</div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  <CodePill>-meta:ai</CodePill>
                  <CodePill>-rating:r18</CodePill>
                  <CodePill>-type:video</CodePill>
                </div>
              </div>
              <div className="rounded-xl border border-border/75 bg-muted/25 p-3">
                <div className="font-medium text-foreground">尺寸与方向自动派生</div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  <CodePill>ratio:landscape</CodePill>
                  <CodePill>ratio:portrait</CodePill>
                  <CodePill>res:4k</CodePill>
                </div>
              </div>
              <div className="rounded-xl border border-border/75 bg-muted/25 p-3">
                <div className="font-medium text-foreground">文件名 / 标题模糊匹配</div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  <CodePill>filename:sunset</CodePill>
                  <CodePill>-filename:draft</CodePill>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="border-border/80 bg-card/90">
          <CardContent className="space-y-3 p-5">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Sparkles className="h-4 w-4 text-primary" />
              自然语言查询（NLQ）
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              搜索框左侧点击「自然语言」按钮后，可以直接输入中文或英文描述，系统会自动解析时间范围、排除词与标签别名：
            </p>
            <div className="flex flex-wrap gap-2 text-xs">
              <Badge variant="outline">最近 7 天的横图 不要 AI</Badge>
              <Badge variant="outline">2025 年 pixiv 动图</Badge>
              <Badge variant="outline">上个月收藏的 4K 壁纸</Badge>
            </div>
          </CardContent>
        </Card>

        <Card className="border-border/80 bg-card/90">
          <CardContent className="space-y-3 p-5">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Image className="h-4 w-4 text-primary" />
              随机图直出 API（图床外链）
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              仅返回公开且安全（Safe）的图片作品，可直接用于博客头图、背景图或个人主页：
            </p>
            <div className="space-y-2 rounded-xl border border-border/75 bg-muted/25 p-3 font-mono text-[11.5px] text-foreground/90">
              <div>GET {origin}/api/img/random</div>
              <div>GET {origin}/api/img/random?orientation=landscape&amp;variant=preview</div>
              <div>GET {origin}/api/img/source:pixiv?orientation=portrait</div>
              <div>GET {origin}/api/img/random?tag=general:blue_sky&amp;format=json</div>
            </div>
            <p className="text-[11px] text-muted-foreground">
              支持参数：<CodePill>q</CodePill> / <CodePill>tag</CodePill> / <CodePill>source</CodePill> /{" "}
              <CodePill>orientation=landscape|portrait|square</CodePill> /{" "}
              <CodePill>variant=preview|original|thumb</CodePill> / <CodePill>format=json</CodePill>
            </p>
          </CardContent>
        </Card>

        <Card className="border-border/80 bg-card/90">
          <CardContent className="space-y-3 p-5">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Code2 className="h-4 w-4 text-primary" />
              分享链接与短链
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              在任意作品详情页右侧展开「分享与短链」部件，即可生成带提取密码、有效期或访问次数限制的公开分享页（
              <CodePill>/share/&lt;token&gt;</CodePill>），或生成易记忆短链（<CodePill>/s/&lt;slug&gt;</CodePill>
              ，加 <CodePill>?raw=1</CodePill> 可直出图片）。
            </p>
          </CardContent>
        </Card>

        <Card className="border-border/80 bg-card/90">
          <CardContent className="space-y-3 p-5">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Keyboard className="h-4 w-4 text-primary" />
              常用快捷键
            </div>
            <div className="grid gap-2 text-xs sm:grid-cols-2">
              <div className="flex items-center justify-between rounded-lg border border-border/75 bg-muted/20 px-3 py-2">
                <span>快速导航目录</span>
                <CodePill>⌘K / Ctrl+K</CodePill>
              </div>
              <div className="flex items-center justify-between rounded-lg border border-border/75 bg-muted/20 px-3 py-2">
                <span>灯箱缩放 / 重置 / 关闭</span>
                <CodePill>+ / − / 0 / Esc</CodePill>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="border-border/80 bg-card/90">
          <CardContent className="flex items-start gap-3 p-5 text-xs text-muted-foreground">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <div>
              <div className="font-semibold text-foreground">内容分级与本地存档</div>
              <p className="mt-1 leading-relaxed">
                R-18 / R-18G 与 AI 作品默认按个人偏好过滤，可在「设置 → 内容偏好」中随时调整。所有作品元数据与标签目录均以可读 JSON 文件保存在本地存储目录，随时支持离线迁移或重建数据库。
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    </Page>
  );
}
