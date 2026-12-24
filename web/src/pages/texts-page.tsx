import { useMemo, useState } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  ArrowDownAZ,
  ArrowUpAZ,
  Check,
  Clock,
  Copy,
  FileText,
  Loader2,
  PenLine,
  Plus,
  Save,
  Search,
  Upload,
  X,
} from "lucide-react";
import { Badge, Button, Card, CardContent, Input, SegmentedControl, SelectMenu, Textarea, useToast } from "@nayaccr/ui";
import { EmptyHint, Page, PageHeading } from "@/components/layout/page";
import { useAuth } from "@/components/providers/auth-provider";
import { useI18n } from "@/components/providers/locale-provider";
import { MarkdownView } from "@/components/ui/markdown-view";
import { TagChip } from "@/components/ui/tag-chip";
import { TagChipInput } from "@/components/ui/tag-chip-input";
import { api, hasPermission } from "@/lib/api";
import type { AssetView } from "@/lib/types";
import { hashHue } from "@/lib/tag-style";
import {
  cn,
  formatBytes,
  formatDate,
  getTextFormat,
  getTextFormatBadge,
  isHiddenTag,
  isTechnicalTag,
} from "@/lib/utils";

const PAGE_SIZE = 36;

export function TextsPage() {
  const { t } = useI18n();
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [queryInput, setQueryInput] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [formatFilter, setFormatFilter] = useState<"all" | "markdown" | "plain" | "data">("all");
  const [sortBy, setSortBy] = useState("ingested_at");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("desc");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Quick-create inline drawer
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerMode, setComposerMode] = useState<"write" | "preview">("write");
  const [newTitle, setNewTitle] = useState("");
  const [newFormat, setNewFormat] = useState<"markdown" | "plain" | "json" | "yaml" | "toml">("markdown");
  const [newContent, setNewContent] = useState("");
  const [newTags, setNewTags] = useState<string[]>([]);
  const [newVisibility, setNewVisibility] = useState<"public" | "private">("public");
  const [saving, setSaving] = useState(false);

  const canUpload = hasPermission(user, "upload");

  const listQuery = useInfiniteQuery({
    queryKey: ["assets", "list", "texts", appliedQuery, sortBy, sortOrder],
    queryFn: ({ pageParam }) =>
      api.listAssets({
        q: appliedQuery || undefined,
        media_type: "text",
        sort_by: sortBy,
        sort_order: sortOrder,
        limit: PAGE_SIZE,
        offset: pageParam,
      }),
    initialPageParam: 0,
    getNextPageParam: (last) =>
      last.offset + last.items.length < last.total ? last.offset + last.items.length : undefined,
  });

  const allItems = useMemo(
    () => listQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [listQuery.data]
  );

  const items = useMemo(() => {
    if (formatFilter === "all") return allItems;
    return allItems.filter((asset) => {
      const fmt = getTextFormat(asset);
      if (formatFilter === "markdown") return fmt === "markdown";
      if (formatFilter === "plain") return fmt === "plain";
      return fmt === "json" || fmt === "yaml" || fmt === "toml" || fmt === "csv";
    });
  }, [allItems, formatFilter]);

  const total = listQuery.data?.pages[0]?.total ?? 0;

  const handleQuickCreate = async () => {
    if (!newContent.trim()) return;
    setSaving(true);
    try {
      const res = await api.createTextAsset({
        title: newTitle.trim() || undefined,
        content: newContent,
        format: newFormat,
        visibility: newVisibility,
        canonical_tags: newTags.map((s) => s.trim()).filter(Boolean),
      });
      await qc.invalidateQueries({ queryKey: ["assets"] });
      toast({
        variant: res.duplicate_skipped ? "warning" : "success",
        title: res.duplicate_skipped ? t("相同文本已存在，跳过重复创建", "Duplicate text skipped") : t("已保存新文本", "Text saved"),
        description: res.title || res.asset_key,
      });
      setNewTitle("");
      setNewContent("");
      setNewTags([]);
      setComposerMode("write");
      setComposerOpen(false);
    } catch (err) {
      toast({ variant: "error", title: t("创建失败", "Failed to save"), description: String(err) });
    } finally {
      setSaving(false);
    }
  };

  const handleQuickCopy = async (asset: AssetView) => {
    try {
      const res = await api.getAssetText(asset.asset_key);
      await navigator.clipboard.writeText(res.content);
      setCopiedKey(asset.asset_key);
      toast({ variant: "success", title: t("已复制全文", "Copied text"), description: asset.title || asset.original_filename });
      window.setTimeout(() => {
        setCopiedKey((cur) => (cur === asset.asset_key ? null : cur));
      }, 1800);
    } catch (err) {
      toast({ variant: "error", title: t("复制失败", "Copy failed"), description: String(err) });
    }
  };

  const DirectionIcon = sortOrder === "desc" ? ArrowDownAZ : ArrowUpAZ;

  return (
    <Page width="wide">
      <PageHeading
        icon={<FileText className="h-5 w-5" />}
        title={t("文本", "Texts")}
        count={listQuery.isPending ? undefined : total}
        description={t(
          "独立归档的 Markdown、纯文本笔记、Prompt 与片段，画廊默认保持纯图视感。",
          "Archived Markdown, plain-text notes, prompts & snippets kept separate from the visual gallery."
        )}
      />

      {/* Toolbar */}
      <div className="ng-toolbar">
        <div className="relative min-w-0 flex-1 basis-56">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            value={queryInput}
            onChange={(e) => setQueryInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                setAppliedQuery(queryInput.trim());
              }
            }}
            placeholder={t("搜索标题、正文摘要或标签…", "Search title, excerpt, or tags…")}
            className="ng-search"
          />
          {queryInput && (
            <button
              type="button"
              aria-label={t("清空", "Clear")}
              onClick={() => {
                setQueryInput("");
                setAppliedQuery("");
              }}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <SegmentedControl
          ariaLabel={t("文本格式筛选", "Format filter")}
          size="sm"
          value={formatFilter}
          onValueChange={(v) => setFormatFilter(v as typeof formatFilter)}
          options={[
            { value: "all", label: t("全部", "All") },
            { value: "markdown", label: "Markdown" },
            { value: "plain", label: t("纯文本", "Plain") },
            { value: "data", label: "JSON/YAML" },
          ]}
        />

        <SelectMenu
          ariaLabel={t("排序", "Sort")}
          prefix={t("排序", "Sort")}
          size="sm"
          value={sortBy}
          onValueChange={setSortBy}
          options={[
            { value: "ingested_at", label: t("入库时间", "Ingested"), icon: <Clock className="h-3.5 w-3.5" /> },
            { value: "source_updated_at", label: t("最近编辑", "Updated"), icon: <PenLine className="h-3.5 w-3.5" /> },
            { value: "title", label: t("标题", "Title"), icon: <FileText className="h-3.5 w-3.5" /> },
          ]}
        />

        <Button
          variant="outline"
          size="sm"
          className="gap-1.5"
          onClick={() => setSortOrder((o) => (o === "desc" ? "asc" : "desc"))}
        >
          <DirectionIcon className="h-3.5 w-3.5" />
          {sortOrder === "desc" ? t("最新优先", "Newest") : t("最早优先", "Oldest")}
        </Button>

        {canUpload && (
          <div className="flex items-center gap-1.5 sm:ml-auto">
            <Button size="sm" onClick={() => setComposerOpen((v) => !v)}>
              {composerOpen ? <X className="mr-1.5 h-3.5 w-3.5" /> : <Plus className="mr-1.5 h-3.5 w-3.5" />}
              {composerOpen ? t("收起新建", "Close") : t("新建文本", "New Text")}
            </Button>
            <Link to="/upload" search={{ tab: "file" }}>
              <Button size="sm" variant="outline">
                <Upload className="mr-1.5 h-3.5 w-3.5" />
                {t("上传文件", "Upload File")}
              </Button>
            </Link>
          </div>
        )}
      </div>

      {/* Inline Quick Composer */}
      {canUpload && composerOpen && (
        <Card className="ng-surface border-primary/30">
          <CardContent className="space-y-3 p-4">
            <div className="grid gap-2.5 sm:grid-cols-[minmax(0,1fr)_10.5rem_8.5rem_auto]">
              <Input
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder={t("标题（留空按时间命名）", "Title (optional)")}
              />
              <SelectMenu
                ariaLabel={t("文本格式", "Text format")}
                fullWidth
                value={newFormat}
                onValueChange={(v) => setNewFormat(v as typeof newFormat)}
                options={[
                  { value: "markdown", label: "Markdown (.md)" },
                  { value: "plain", label: t("纯文本 (.txt)", "Plain (.txt)") },
                  { value: "json", label: "JSON (.json)" },
                  { value: "yaml", label: "YAML (.yaml)" },
                  { value: "toml", label: "TOML (.toml)" },
                ]}
              />
              <SelectMenu
                ariaLabel={t("可见性", "Visibility")}
                fullWidth
                value={newVisibility}
                onValueChange={(v) => setNewVisibility(v as "public" | "private")}
                options={[
                  { value: "public", label: t("公开", "Public") },
                  { value: "private", label: t("私有", "Private") },
                ]}
              />
              {newFormat === "markdown" && (
                <SegmentedControl
                  ariaLabel={t("模式", "Mode")}
                  size="sm"
                  value={composerMode}
                  onValueChange={(v) => setComposerMode(v as "write" | "preview")}
                  options={[
                    { value: "write", label: t("编写", "Write") },
                    { value: "preview", label: t("预览", "Preview") },
                  ]}
                />
              )}
            </div>

            {newFormat === "markdown" && composerMode === "preview" ? (
              <div className="min-h-[12rem] max-h-[45vh] overflow-y-auto rounded-xl border border-border/75 bg-background/60 p-4">
                {newContent.trim() ? (
                  <MarkdownView content={newContent} />
                ) : (
                  <p className="text-xs text-muted-foreground">{t("暂无可预览内容", "Nothing to preview yet")}</p>
                )}
              </div>
            ) : (
              <Textarea
                rows={8}
                value={newContent}
                onChange={(e) => setNewContent(e.target.value)}
                placeholder={t("写点什么… 支持 Markdown 或纯文本（Ctrl+Enter 快速保存）", "Write Markdown or plain text... (Ctrl+Enter to save)")}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                    e.preventDefault();
                    if (!saving && newContent.trim()) void handleQuickCreate();
                  }
                }}
                className="min-h-[12rem] font-mono text-[13px] leading-6"
              />
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1 basis-56">
                <TagChipInput
                  value={newTags}
                  onChange={setNewTags}
                  placeholder={t("添加标签（可选），回车确认…", "Add tags (optional)...")}
                />
              </div>
              <div className="flex items-center gap-2">
                <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  {Array.from(newContent).length} {t("字", "chars")}
                </span>
                <Button size="sm" disabled={saving || !newContent.trim()} onClick={() => void handleQuickCreate()}>
                  {saving ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Save className="mr-1.5 h-3.5 w-3.5" />}
                  {t("保存文本", "Save Text")}
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Content Grid */}
      {listQuery.isPending ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="skeleton h-52 rounded-2xl" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <EmptyHint
          icon={<FileText className="h-6 w-6" />}
          title={t("暂无文本资产", "No text assets yet")}
          description={t(
            "可以点击上方「新建文本」在线撰写，或上传本地 .txt / .md / .json 等文本文件。",
            "Click New Text to compose online, or upload local .txt / .md / .json files."
          )}
          action={
            canUpload ? (
              <Button size="sm" onClick={() => setComposerOpen(true)}>
                <Plus className="mr-1.5 h-3.5 w-3.5" />
                {t("立即新建文本", "Create First Text")}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((asset) => {
              const extra = (asset.extra || {}) as Record<string, unknown>;
              const excerpt = typeof extra.text_excerpt === "string" ? extra.text_excerpt : "";
              const charCount = typeof extra.text_char_count === "number" ? extra.text_char_count : undefined;
              const lineCount = typeof extra.text_line_count === "number" ? extra.text_line_count : undefined;
              const displayTitle = asset.title || asset.original_filename || asset.asset_key;
              const artist = asset.artist_name || asset.uploader_username || "";
              const rating = (asset.age_rating || "safe").toLowerCase();
              const tags = (asset.derived_tags || [])
                .filter((tag) => !isHiddenTag(tag) && !isTechnicalTag(tag) && !tag.startsWith("artist:") && !tag.startsWith("meta:"))
                .slice(0, 4);

              return (
                <article
                  key={asset.asset_key}
                  className="ng-surface group flex flex-col justify-between overflow-hidden transition-all hover:border-primary/40 hover:shadow-md"
                >
                  <div className="flex flex-1 flex-col p-4">
                    {/* Card top meta */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="primary" className="gap-1 font-mono text-[10px]">
                          <FileText className="h-2.5 w-2.5" />
                          {getTextFormatBadge(asset)}
                        </Badge>
                        {rating !== "safe" && (
                          <Badge variant="destructive" className="text-[10px]">
                            {rating === "r18g" ? "R-18G" : "R-18"}
                          </Badge>
                        )}
                        {asset.visibility === "private" && (
                          <Badge variant="warning" className="text-[10px]">
                            {t("私有", "Private")}
                          </Badge>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => void handleQuickCopy(asset)}
                        title={t("一键复制全文", "Copy full text")}
                        className="inline-flex h-7 items-center gap-1 rounded-lg border border-border/70 bg-background/70 px-2 text-[11px] text-muted-foreground opacity-75 transition-all hover:border-primary/40 hover:text-foreground hover:opacity-100"
                      >
                        {copiedKey === asset.asset_key ? (
                          <Check className="h-3 w-3 text-emerald-500" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        <span>{copiedKey === asset.asset_key ? t("已复制", "Copied") : t("复制", "Copy")}</span>
                      </button>
                    </div>

                    {/* Title & Excerpt link */}
                    <Link
                      to="/asset/$key"
                      params={{ key: asset.asset_key }}
                      className="mt-2.5 flex flex-1 flex-col focus-ring rounded-lg"
                    >
                      <h2 className="line-clamp-2 text-[15px] font-semibold leading-snug text-foreground transition-colors group-hover:text-primary">
                        {displayTitle}
                      </h2>
                      <p className="mt-2 line-clamp-5 flex-1 whitespace-pre-line text-xs leading-relaxed text-muted-foreground">
                        {excerpt || asset.original_filename || t("点击打开阅读全文…", "Click to read full document...")}
                      </p>
                    </Link>

                    {/* Tags */}
                    {tags.length > 0 && (
                      <div className="mt-3 flex flex-wrap gap-1">
                        {tags.map((tag) => (
                          <TagChip
                            key={tag}
                            tag={tag}
                            size="xs"
                            onClick={(tg) => {
                              setQueryInput(tg);
                              setAppliedQuery(tg);
                            }}
                          />
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Card Footer */}
                  <footer className="flex items-center justify-between gap-2 border-t border-border/60 bg-muted/20 px-4 py-2 text-[11px] text-muted-foreground">
                    <div className="flex min-w-0 items-center gap-1.5">
                      {artist && (
                        <>
                          <span
                            className="ng-avatar h-4 w-4 shrink-0 text-[9px]"
                            style={{ ["--avatar-h" as string]: String(hashHue(artist)) }}
                          >
                            {artist.slice(0, 1).toUpperCase()}
                          </span>
                          <span className="truncate">{artist}</span>
                        </>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2 font-mono text-[10.5px] tabular-nums">
                      {charCount !== undefined && (
                        <span>
                          {charCount}
                          {t("字", "c")}
                          {lineCount ? `/${lineCount}${t("行", "L")}` : ""}
                        </span>
                      )}
                      {asset.file_size ? <span>{formatBytes(asset.file_size)}</span> : null}
                      <span className="hidden sm:inline">{formatDate(asset.source_updated_at || asset.ingested_at)}</span>
                    </div>
                  </footer>
                </article>
              );
            })}
          </div>

          {listQuery.hasNextPage && (
            <div className="flex justify-center pt-4">
              <Button
                variant="outline"
                size="sm"
                disabled={listQuery.isFetchingNextPage}
                onClick={() => void listQuery.fetchNextPage()}
              >
                {listQuery.isFetchingNextPage && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                {t("加载更多文本", "Load more texts")}
              </Button>
            </div>
          )}
        </>
      )}
    </Page>
  );
}
