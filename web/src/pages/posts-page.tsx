import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ExternalLink, MessageSquareText, Search, TriangleAlert } from "lucide-react";
import { SegmentedControl } from "@nayaccr/ui";
import { EmptyHint, Page, PageHeading } from "@/components/layout/page";
import { useI18n } from "@/components/providers/locale-provider";
import { TagChip } from "@/components/ui/tag-chip";
import { api } from "@/lib/api";
import type { GalleryPost } from "@/lib/types";
import { hashHue } from "@/lib/tag-style";
import { cn } from "@/lib/utils";

const SOURCE_LABEL: Record<string, string> = {
  x: "X",
  misskey: "Misskey",
  fanbox: "FANBOX",
  pixiv: "Pixiv",
  manual: "Manual",
};

export function PostsPage() {
  const { t } = useI18n();
  const [source, setSource] = useState("all");
  const [q, setQ] = useState("");

  const postsQuery = useQuery({
    queryKey: ["posts", source, q],
    queryFn: () =>
      api.listPosts({
        source: source === "all" ? undefined : source,
        q: q.trim() || undefined,
        limit: 40,
      }),
  });

  const items = postsQuery.data?.items || [];

  return (
    <Page width="narrow">
      <PageHeading
        icon={<MessageSquareText className="h-5 w-5" />}
        title={t("帖子流", "Posts")}
        count={postsQuery.data?.total}
        description={t("来自 X、Misskey、FANBOX 的图文动态与关联插画。", "Creator posts from X, Misskey and FANBOX with linked artworks.")}
      />

      <div className="ng-toolbar">
        <div className="relative min-w-0 flex-1 basis-56">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("搜索正文、作者或 @handle…", "Search content, author or @handle…")}
            className="ng-search !pr-3"
          />
        </div>
        <SegmentedControl
          ariaLabel={t("帖子来源", "Post source")}
          size="sm"
          value={source}
          onValueChange={setSource}
          options={[
            { value: "all", label: t("全部", "All") },
            { value: "x", label: "X" },
            { value: "misskey", label: "Misskey" },
            { value: "fanbox", label: "FANBOX" },
          ]}
        />
      </div>

      {postsQuery.isLoading ? (
        <div className="space-y-4">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="skeleton h-40 rounded-2xl" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <EmptyHint
          icon={<MessageSquareText className="h-6 w-6" />}
          title={t("暂无帖子", "No posts yet")}
          description={t("启用 X / Misskey / FANBOX 抓取插件后，帖子会自动同步到这里。", "Enable the X / Misskey / FANBOX scraper plugins to sync posts here.")}
        />
      ) : (
        <div className="space-y-4">
          {items.map((post) => (
            <PostCard key={post.post_key} post={post} />
          ))}
        </div>
      )}
    </Page>
  );
}

function PostCard({ post }: { post: GalleryPost }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [revealed, setRevealed] = useState(!post.content_warning);
  const name = post.author_name || post.author_handle || post.author_key;
  const when = post.posted_at || post.scraped_at;
  const media = post.attachments.filter((a) => a.asset_key);

  return (
    <article className="ng-surface p-4 sm:p-5">
      <header className="flex items-start gap-3">
        {post.author_avatar_url ? (
          <img src={post.author_avatar_url} alt="" className="h-10 w-10 shrink-0 rounded-full object-cover" />
        ) : (
          <span className="ng-avatar h-10 w-10 text-sm" style={{ ["--avatar-h" as string]: String(hashHue(name)) }}>
            {name.slice(0, 1).toUpperCase()}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <p className="truncate text-sm font-semibold">{name}</p>
            {post.author_handle && <p className="truncate text-xs text-muted-foreground">@{post.author_handle}</p>}
          </div>
          <p className="ng-num text-[11px] text-muted-foreground">{relativeTime(when, t)}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
            {SOURCE_LABEL[post.source] || post.source}
          </span>
          {post.source_url && (
            <a
              href={post.source_url}
              target="_blank"
              rel="noreferrer"
              className="ng-icon-btn h-7 w-7"
              title={t("查看原帖", "Open original")}
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      </header>

      <div className="mt-3 space-y-3 pl-0 sm:pl-[52px]">
        {post.content_warning && !revealed ? (
          <button
            type="button"
            onClick={() => setRevealed(true)}
            className="flex w-full items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/[0.08] px-3 py-2.5 text-left text-xs text-amber-700 dark:text-amber-300"
          >
            <TriangleAlert className="h-4 w-4 shrink-0" />
            <span className="flex-1">{post.content_warning}</span>
            <span className="font-medium underline-offset-4 hover:underline">{t("显示内容", "Show")}</span>
          </button>
        ) : (
          <>
            {post.content && <p className="whitespace-pre-wrap text-[14px] leading-relaxed text-foreground/90">{post.content}</p>}
            {media.length > 0 && (
              <div className={cn("grid gap-1.5 overflow-hidden rounded-xl", media.length === 1 ? "grid-cols-1" : "grid-cols-2")}>
                {media.slice(0, 4).map((att, idx) => (
                  <Link
                    key={att.asset_key}
                    to="/asset/$key"
                    params={{ key: att.asset_key! }}
                    className={cn(
                      "relative block overflow-hidden bg-muted",
                      media.length === 1 ? "aspect-[16/10]" : media.length === 3 && idx === 0 ? "row-span-2 aspect-auto" : "aspect-square"
                    )}
                  >
                    <img
                      src={`/api/v1/assets/${encodeURIComponent(att.asset_key!)}/file?variant=thumb`}
                      alt={att.description || att.asset_key}
                      loading="lazy"
                      className="h-full w-full object-cover transition-transform duration-500 hover:scale-[1.03]"
                    />
                    {idx === 3 && media.length > 4 && (
                      <span className="absolute inset-0 grid place-items-center bg-black/50 text-lg font-semibold text-white">
                        +{media.length - 4}
                      </span>
                    )}
                  </Link>
                ))}
              </div>
            )}
          </>
        )}
        {post.canonical_tags.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {post.canonical_tags.map((tag) => (
              <TagChip key={tag} tag={tag} size="xs" onClick={(tg) => void navigate({ to: "/", search: { q: tg } })} />
            ))}
          </div>
        )}
      </div>
    </article>
  );
}

function relativeTime(raw: string | undefined, t: (zh: string, en: string) => string): string {
  if (!raw) return "";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  const diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 60) return t("刚刚", "just now");
  if (diff < 3600) return t(`${Math.floor(diff / 60)} 分钟前`, `${Math.floor(diff / 60)}m ago`);
  if (diff < 86400) return t(`${Math.floor(diff / 3600)} 小时前`, `${Math.floor(diff / 3600)}h ago`);
  if (diff < 86400 * 7) return t(`${Math.floor(diff / 86400)} 天前`, `${Math.floor(diff / 86400)}d ago`);
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}
