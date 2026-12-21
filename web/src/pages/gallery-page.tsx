import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  ArrowDownAZ,
  ArrowUpAZ,
  CalendarDays,
  CheckSquare,
  Clock,
  EyeOff,
  FileText,
  Hash,
  ImageOff,
  Images,
  Loader2,
  Maximize2,
  Minimize2,
  PenLine,
  Search,
  Shuffle,
  Sparkles,
  Tag,
  Trash2,
  Type,
  Upload,
  X,
} from "lucide-react";
import { Button, FloatingPanel, Input, SelectMenu, useToast } from "@nayaccr/ui";
import { ContentFilterToggles, FilterPill } from "@/components/gallery/content-filter-toggles";
import { MasonryGrid, MasonrySkeleton, countVisibleItems } from "@/components/gallery/masonry-grid";
import { useIsEmbeddedPane } from "@/components/layout/embedded-pane-context";
import { EmptyHint, PageHeading } from "@/components/layout/page";
import { useNyaShell } from "@/components/layout/shell/app-shell";
import { TagChip } from "@/components/ui/tag-chip";
import { useAuth } from "@/components/providers/auth-provider";
import { useI18n } from "@/components/providers/locale-provider";
import { api, hasPermission } from "@/lib/api";
import type { AssetMediaType } from "@/lib/types";
import { cn } from "@/lib/utils";

export interface GallerySearchParams {
  q?: string;
  source?: string;
  media_type?: AssetMediaType;
  rating?: string;
  sort_by?: string;
  sort_order?: "asc" | "desc";
  offset?: number;
}

const PAGE_SIZE = 48;
const MIN_COLLAPSED_CARDS = 18;
const AUTO_FILL_PAGE_LIMIT = 6;
const GUEST_AI_KEY = "nyagallery.guest.show_ai";
const COLLAPSE_KEY = "nyagallery.gallery.collapse";
const FIT_KEY = "nyagallery.gallery.fit";

export function GalleryPage({
  searchParams,
  onSearchParamsChange,
}: {
  searchParams: GallerySearchParams;
  onSearchParamsChange: (next: GallerySearchParams) => void;
}) {
  const { t } = useI18n();
  const { user, updatePreferences } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const isEmbedded = useIsEmbeddedPane();
  const shell = useNyaShell();
  const headingInHeader = Boolean(!isEmbedded && shell?.hasHeaderToolbar);

  const [queryInput, setQueryInput] = useState(searchParams.q || "");
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [randomMode, setRandomMode] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [batchTagDraft, setBatchTagDraft] = useState("");
  const [collapseWorks, setCollapseWorks] = useState(() => localStorage.getItem(COLLAPSE_KEY) !== "false");
  const [guestShowAi, setGuestShowAi] = useState(() => localStorage.getItem(GUEST_AI_KEY) !== "false");
  const [localFit, setLocalFit] = useState<"fill" | "fit">(() => (localStorage.getItem(FIT_KEY) === "fit" ? "fit" : "fill"));
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const canBatch = hasPermission(user, "edit_tags") || hasPermission(user, "delete");
  const toggleSelectKey = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const fitMode = user?.preferences.view_fit ?? localFit;
  const mediaType: AssetMediaType = searchParams.media_type || "visual";
  const sortBy = searchParams.sort_by || "ingested_at";
  const sortOrder = searchParams.sort_order || "desc";
  const q = searchParams.q;
  const excludeAi = !user && !guestShowAi;

  useEffect(() => setQueryInput(searchParams.q || ""), [searchParams.q]);

  const closeSuggest = useCallback(() => setSuggestOpen(false), []);

  const listQuery = useInfiniteQuery({
    queryKey: ["assets", "list", q, searchParams.source, mediaType, searchParams.rating, sortBy, sortOrder, excludeAi],
    queryFn: ({ pageParam }) =>
      api.listAssets({
        q,
        source: searchParams.source,
        media_type: mediaType,
        rating: searchParams.rating,
        sort_by: sortBy,
        sort_order: sortOrder,
        exclude_ai: excludeAi || undefined,
        limit: PAGE_SIZE,
        offset: pageParam,
      }),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.offset + last.items.length < last.total ? last.offset + last.items.length : undefined),
    enabled: !randomMode,
  });

  const randomQuery = useQuery({
    queryKey: ["assets", "random", q, mediaType],
    queryFn: () => api.randomAssets(24, q, mediaType),
    enabled: randomMode,
  });

  const sensitiveQuery = useQuery({
    queryKey: [
      "assets",
      "sensitive-count",
      q,
      searchParams.source,
      mediaType,
      searchParams.rating,
      excludeAi,
      user?.preferences.show_r18,
      user?.preferences.show_r18g,
      user?.preferences.show_ai,
    ],
    queryFn: () =>
      api.sensitiveCount({
        q,
        source: searchParams.source,
        media_type: mediaType,
        rating: searchParams.rating,
        exclude_ai: excludeAi || undefined,
      }),
    enabled: !randomMode,
    staleTime: 20_000,
  });

  const bulkMutation = useMutation({
    mutationFn: (payload: Parameters<typeof api.bulkAssets>[0]) => api.bulkAssets(payload),
    onSuccess: (res) => {
      toast({
        variant: "success",
        title: t(`批量操作完成：已处理 ${res.processed} 项`, `Batch done: ${res.processed} updated`),
        description: res.skipped > 0 ? t(`跳过 ${res.skipped} 项`, `${res.skipped} skipped`) : undefined,
      });
      setSelectedKeys(new Set());
      setBatchTagDraft("");
      void queryClient.invalidateQueries({ queryKey: ["assets"] });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const lastToken = (queryInput.split(/\s+/).pop() || "").replace(/^-/, "");
  const suggestQuery = useQuery({
    queryKey: ["tags", "suggest", lastToken],
    queryFn: () => api.suggestTags(lastToken, 8),
    enabled: suggestOpen && lastToken.length >= 1,
  });

  const items = useMemo(
    () => (randomMode ? randomQuery.data?.items ?? [] : listQuery.data?.pages.flatMap((p) => p.items) ?? []),
    [listQuery.data, randomMode, randomQuery.data]
  );
  const total = randomMode ? items.length : listQuery.data?.pages[0]?.total ?? 0;
  const isPending = randomMode ? randomQuery.isPending : listQuery.isPending;
  const loadedPages = listQuery.data?.pages.length ?? 0;
  const visibleCount = useMemo(() => countVisibleItems(items, collapseWorks), [items, collapseWorks]);

  // Infinite scroll + auto-fill when collapsing pages leaves too few visible cards.
  useEffect(() => {
    if (randomMode) return;
    const el = sentinelRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && listQuery.hasNextPage && !listQuery.isFetchingNextPage) {
          void listQuery.fetchNextPage();
        }
      },
      { rootMargin: "1200px 0px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [listQuery, randomMode]);

  useEffect(() => {
    if (randomMode || listQuery.isPending || listQuery.isFetchingNextPage || !listQuery.hasNextPage) return;
    if (collapseWorks && items.length > 0 && visibleCount < MIN_COLLAPSED_CARDS && loadedPages < AUTO_FILL_PAGE_LIMIT) {
      void listQuery.fetchNextPage();
    }
  }, [collapseWorks, items.length, listQuery, loadedPages, randomMode, visibleCount]);

  const activeTags = useMemo(() => (q ? q.split(/\s+/).filter(Boolean) : []), [q]);

  const applyQuery = (next: string) => {
    const trimmed = next.trim();
    setRandomMode(false);
    setSuggestOpen(false);
    onSearchParamsChange({ ...searchParams, q: trimmed || undefined, offset: undefined });
  };

  const addTagToQuery = (tag: string) => {
    const tokens = new Set(activeTags);
    if (tokens.has(tag)) tokens.delete(tag);
    else tokens.add(tag);
    applyQuery(Array.from(tokens).join(" "));
  };

  const pickSuggestion = (name: string) => {
    const tokens = queryInput.trim().split(/\s+/).filter(Boolean);
    const neg = tokens[tokens.length - 1]?.startsWith("-") ? "-" : "";
    if (tokens.length > 0 && !queryInput.endsWith(" ")) tokens[tokens.length - 1] = neg + name;
    else tokens.push(name);
    const next = tokens.join(" ");
    setQueryInput(next + " ");
    applyQuery(next);
  };

  const runNatural = async () => {
    if (!queryInput.trim()) return;
    try {
      const plan = await api.naturalQuery(queryInput.trim());
      setQueryInput(plan.query);
      applyQuery(plan.query);
      toast({ title: t("已按语义解析", "Parsed natural query"), description: plan.query || t("未匹配已知标签", "No known tags") });
    } catch (err) {
      toast({ variant: "error", title: String(err) });
    }
  };

  const toggleFit = () => {
    const next = fitMode === "fill" ? "fit" : "fill";
    setLocalFit(next);
    localStorage.setItem(FIT_KEY, next);
    if (user) void updatePreferences({ view_fit: next });
  };

  const sortOptions = useMemo(
    () => [
      { value: "ingested_at", label: t("入库时间", "Ingested"), icon: <Clock className="h-3.5 w-3.5" /> },
      { value: "published_at", label: t("作品日期", "Artwork date"), icon: <CalendarDays className="h-3.5 w-3.5" /> },
      { value: "uploaded_at", label: t("上传时间", "Uploaded"), icon: <Clock className="h-3.5 w-3.5" /> },
      { value: "scraped_at", label: t("抓取时间", "Scraped"), icon: <Clock className="h-3.5 w-3.5" /> },
      { value: "captured_at", label: t("拍摄时间", "Captured"), icon: <CalendarDays className="h-3.5 w-3.5" /> },
      { value: "source_updated_at", label: t("平台更新", "Source updated"), icon: <Images className="h-3.5 w-3.5" /> },
      { value: "original_filename", label: t("原始文件名", "Filename"), icon: <FileText className="h-3.5 w-3.5" /> },
      { value: "title", label: t("标题", "Title"), icon: <Type className="h-3.5 w-3.5" /> },
      { value: "artist_name", label: t("画师", "Artist"), icon: <PenLine className="h-3.5 w-3.5" /> },
      { value: "source_id", label: t("作品 ID", "Source ID"), icon: <Hash className="h-3.5 w-3.5" /> },
    ],
    [t]
  );

  const DirectionIcon = sortOrder === "desc" ? ArrowDownAZ : ArrowUpAZ;
  const headingCount = isPending ? undefined : randomMode ? t("随机漫游", "Random") : total;

  return (
    <div className={cn("px-4 pb-10 sm:px-6", headingInHeader ? "pt-2 sm:pt-3" : "pt-6")}>
      <header className="mb-5 space-y-3">
        <PageHeading
          icon={<Images className="h-5 w-5" />}
          title={t("画廊", "Gallery")}
          count={headingCount}
        />

        <div className="ng-toolbar">
          <div ref={searchBoxRef} className="relative w-full sm:w-80 lg:w-96">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              value={queryInput}
              onChange={(e) => {
                setQueryInput(e.target.value);
                setSuggestOpen(true);
              }}
              onFocus={() => setSuggestOpen(true)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (e.ctrlKey || e.metaKey) void runNatural();
                  else applyQuery(queryInput);
                }
                if (e.key === "Escape") setSuggestOpen(false);
              }}
              placeholder={t("搜索标签，如 character:miku -rating:r18", "Search tags, e.g. character:miku -rating:r18")}
              className="ng-search"
            />
            <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
              {queryInput && (
                <button
                  type="button"
                  aria-label={t("清空", "Clear")}
                  onClick={() => {
                    setQueryInput("");
                    applyQuery("");
                  }}
                  className="rounded p-1 text-muted-foreground hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
              <button
                type="button"
                title={t("语义解析（Ctrl+Enter）", "Natural language (Ctrl+Enter)")}
                onClick={() => void runNatural()}
                className="rounded p-1 text-primary/80 hover:text-primary"
              >
                <Sparkles className="h-3.5 w-3.5" />
              </button>
            </div>

            <FloatingPanel
              open={suggestOpen && (suggestQuery.data?.length ?? 0) > 0}
              anchorRef={searchBoxRef}
              onClose={closeSuggest}
              exactAnchorWidth
              minWidth={240}
              maxWidth={560}
              role="listbox"
              ariaLabel={t("标签搜索建议", "Tag suggestions")}
              className="ng-popover animate-nya-pop-in overflow-auto rounded-xl p-1.5 shadow-xl"
            >
              <div className="max-h-72 overflow-y-auto">
                {(suggestQuery.data || []).map((tag) => (
                  <button
                    key={tag.name}
                    type="button"
                    onClick={() => pickSuggestion(tag.name)}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-accent"
                  >
                    <TagChip tag={tag.name} size="xs" showCategory />
                    {tag.labels?.["zh-CN"] && <span className="truncate text-muted-foreground">{tag.labels["zh-CN"]}</span>}
                  </button>
                ))}
              </div>
            </FloatingPanel>
          </div>

          <SelectMenu
            ariaLabel={t("排序", "Sort")}
            prefix={t("排序", "Sort")}
            size="sm"
            value={sortBy}
            onValueChange={(v) => {
              setRandomMode(false);
              onSearchParamsChange({ ...searchParams, sort_by: v, offset: undefined });
            }}
            options={sortOptions}
          />
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5"
            onClick={() => onSearchParamsChange({ ...searchParams, sort_order: sortOrder === "desc" ? "asc" : "desc" })}
          >
            <DirectionIcon className="h-3.5 w-3.5" />
            {sortOrder === "desc" ? t("最新优先", "Newest") : t("最早优先", "Oldest")}
          </Button>
          <SelectMenu
            ariaLabel={t("类型", "Media type")}
            prefix={t("类型", "Type")}
            size="sm"
            value={mediaType}
            onValueChange={(v) => {
              setRandomMode(false);
              onSearchParamsChange({
                ...searchParams,
                media_type: v === "visual" ? undefined : (v as AssetMediaType),
                offset: undefined,
              });
            }}
            options={[
              { value: "visual", label: t("视觉作品", "Visual") },
              { value: "image", label: t("仅图片", "Images") },
              { value: "video", label: t("仅视频", "Videos") },
              { value: "text", label: t("仅文本", "Texts") },
              { value: "all", label: t("全部类型", "All") },
            ]}
          />
          <SelectMenu
            ariaLabel={t("来源", "Source")}
            prefix={t("来源", "Source")}
            size="sm"
            value={searchParams.source || "all"}
            onValueChange={(v) => {
              setRandomMode(false);
              onSearchParamsChange({ ...searchParams, source: v === "all" ? undefined : v, offset: undefined });
            }}
            options={[
              { value: "all", label: t("全部", "All") },
              { value: "upload", label: t("本地上传", "Upload") },
              { value: "watch", label: t("目录监听", "Watch") },
              { value: "pixiv", label: "Pixiv" },
              { value: "x", label: "X" },
              { value: "fanbox", label: "FANBOX" },
              { value: "misskey", label: "Misskey" },
            ]}
          />

          <span className="ng-toolbar-divider" />

          <ContentFilterToggles
            guestShowAi={guestShowAi}
            onGuestShowAiChange={(v) => {
              setGuestShowAi(v);
              localStorage.setItem(GUEST_AI_KEY, String(v));
            }}
          />
          <FilterPill
            label={t("折叠多页", "Collapse pages")}
            checked={collapseWorks}
            onCheckedChange={(v) => {
              setCollapseWorks(v);
              localStorage.setItem(COLLAPSE_KEY, String(v));
            }}
          />

          <div className="flex items-center gap-1 sm:ml-auto">
            <button
              type="button"
              className="ng-icon-btn focus-ring"
              onClick={toggleFit}
              title={fitMode === "fit" ? t("切换为填充裁切", "Switch to fill") : t("切换为适应全图", "Switch to fit")}
            >
              {fitMode === "fit" ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </button>
            <button
              type="button"
              data-active={randomMode}
              className={cn("ng-icon-btn focus-ring")}
              onClick={() => (randomMode ? void randomQuery.refetch() : setRandomMode(true))}
              title={randomMode ? t("再随机一组", "Shuffle again") : t("随机漫游", "Random")}
            >
              <Shuffle className="h-4 w-4" />
            </button>
            {randomMode && (
              <Button variant="ghost" size="sm" className="h-8 px-2 text-xs" onClick={() => setRandomMode(false)}>
                {t("退出随机", "Exit")}
              </Button>
            )}
            {canBatch && (
              <button
                type="button"
                data-active={selectionMode}
                className={cn("ng-icon-btn focus-ring")}
                onClick={() => {
                  setSelectionMode((prev) => {
                    if (prev) setSelectedKeys(new Set());
                    return !prev;
                  });
                }}
                title={selectionMode ? t("退出批量选择", "Exit batch select") : t("批量管理作品", "Batch select")}
              >
                <CheckSquare className="h-4 w-4" />
              </button>
            )}
            {hasPermission(user, "upload") && (
              <Link to="/upload">
                <Button size="sm" className="gap-1.5">
                  <Upload className="h-3.5 w-3.5" />
                  {t("上传", "Upload")}
                </Button>
              </Link>
            )}
          </div>
        </div>

        {activeTags.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 px-1">
            <span className="mr-1 text-[11px] text-muted-foreground">{t("当前筛选", "Filters")}</span>
            {activeTags.map((tag) => (
              <TagChip key={tag} tag={tag} size="sm" active onRemove={addTagToQuery} />
            ))}
            <button
              type="button"
              onClick={() => {
                setQueryInput("");
                applyQuery("");
              }}
              className="ml-1 text-[11px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            >
              {t("清除全部", "Clear all")}
            </button>
          </div>
        )}

        {!randomMode && (sensitiveQuery.data?.hidden_total ?? 0) > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-card/80 px-3.5 py-2 text-xs text-muted-foreground">
            <div className="flex flex-wrap items-center gap-1.5">
              <EyeOff className="h-3.5 w-3.5 text-primary" />
              <span>
                {t(
                  `已按当前内容偏好隐藏 ${sensitiveQuery.data!.hidden_total} 张作品`,
                  `${sensitiveQuery.data!.hidden_total} artwork(s) hidden by current content filters`
                )}
              </span>
              <span className="text-[11px] text-muted-foreground/80">
                (
                {[
                  sensitiveQuery.data!.hidden_r18 > 0 ? `R-18: ${sensitiveQuery.data!.hidden_r18}` : null,
                  sensitiveQuery.data!.hidden_r18g > 0 ? `R-18G: ${sensitiveQuery.data!.hidden_r18g}` : null,
                  sensitiveQuery.data!.hidden_ai > 0 ? `AI: ${sensitiveQuery.data!.hidden_ai}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                )
              </span>
            </div>
            {user ? (
              <Link to="/settings" className="text-[11px] font-medium text-primary hover:underline">
                {t("调整内容偏好", "Adjust preferences")}
              </Link>
            ) : (
              <Link to="/login" className="text-[11px] font-medium text-primary hover:underline">
                {t("登录后解锁分级筛选", "Sign in to manage rating filters")}
              </Link>
            )}
          </div>
        )}

        {selectionMode && (
          <div className="sticky top-3 z-30 flex flex-wrap items-center gap-2 rounded-2xl border border-primary/35 bg-card/95 px-3.5 py-2.5 shadow-lg backdrop-blur-md">
            <span className="text-xs font-semibold text-foreground">
              {t(`已选 ${selectedKeys.size} 项`, `${selectedKeys.size} selected`)}
            </span>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => setSelectedKeys(new Set(items.map((a) => a.asset_key)))}
            >
              {t("全选已加载", "Select loaded")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={selectedKeys.size === 0}
              onClick={() => setSelectedKeys(new Set())}
            >
              {t("清空", "Clear")}
            </Button>

            {hasPermission(user, "edit_tags") && (
              <>
                <span className="hidden h-4 w-px bg-border sm:inline-block" />
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 px-2.5 text-xs"
                  disabled={selectedKeys.size === 0 || bulkMutation.isPending}
                  onClick={() =>
                    bulkMutation.mutate({
                      asset_keys: Array.from(selectedKeys),
                      action: "visibility",
                      visibility: "public",
                    })
                  }
                >
                  {t("设为公开", "Public")}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 px-2.5 text-xs"
                  disabled={selectedKeys.size === 0 || bulkMutation.isPending}
                  onClick={() =>
                    bulkMutation.mutate({
                      asset_keys: Array.from(selectedKeys),
                      action: "visibility",
                      visibility: "private",
                    })
                  }
                >
                  {t("设为私密", "Private")}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 px-2.5 text-xs"
                  disabled={selectedKeys.size === 0 || bulkMutation.isPending}
                  onClick={() =>
                    bulkMutation.mutate({
                      asset_keys: Array.from(selectedKeys),
                      action: "rating",
                      age_rating: "safe",
                    })
                  }
                >
                  Safe
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 px-2.5 text-xs"
                  disabled={selectedKeys.size === 0 || bulkMutation.isPending}
                  onClick={() =>
                    bulkMutation.mutate({
                      asset_keys: Array.from(selectedKeys),
                      action: "rating",
                      age_rating: "r18",
                    })
                  }
                >
                  R-18
                </Button>
                <div className="flex items-center gap-1">
                  <Input
                    value={batchTagDraft}
                    onChange={(e) => setBatchTagDraft(e.target.value)}
                    placeholder={t("批量加标签（空格分隔）", "Add tags...")}
                    className="h-7 w-40 text-xs"
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    className="h-7 px-2.5 text-xs"
                    disabled={
                      selectedKeys.size === 0 || !batchTagDraft.trim() || bulkMutation.isPending
                    }
                    onClick={() =>
                      bulkMutation.mutate({
                        asset_keys: Array.from(selectedKeys),
                        action: "add_tags",
                        tags: batchTagDraft
                          .split(/[\s,，]+/)
                          .map((s) => s.trim())
                          .filter(Boolean),
                      })
                    }
                  >
                    <Tag className="mr-1 h-3 w-3" />
                    {t("添加", "Add")}
                  </Button>
                </div>
              </>
            )}

            {hasPermission(user, "delete") && (
              <Button
                variant="destructive"
                size="sm"
                className="ml-auto h-7 px-2.5 text-xs"
                disabled={selectedKeys.size === 0 || bulkMutation.isPending}
                onClick={() =>
                  bulkMutation.mutate({
                    asset_keys: Array.from(selectedKeys),
                    action: "delete",
                  })
                }
              >
                <Trash2 className="mr-1 h-3 w-3" />
                {t("移入回收站", "Move to trash")}
              </Button>
            )}
          </div>
        )}
      </header>

      {isPending ? (
        <MasonrySkeleton />
      ) : listQuery.error && !randomMode ? (
        <EmptyHint
          tone="error"
          icon={<ImageOff className="h-6 w-6" />}
          title={t("加载失败", "Failed to load")}
          description={String(listQuery.error)}
          action={
            <Button variant="outline" size="sm" onClick={() => void listQuery.refetch()}>
              {t("重试", "Retry")}
            </Button>
          }
        />
      ) : items.length === 0 ? (
        <EmptyHint
          icon={<ImageOff className="h-6 w-6" />}
          title={activeTags.length > 0 ? t("没有匹配的作品", "No matching works") : t("这里还没有作品", "Nothing here yet")}
          description={
            activeTags.length > 0
              ? t("试试减少筛选标签，或换一个关键词。", "Try removing some tags or use a different keyword.")
              : t("上传第一张插画，或在管理后台接入站点抓取与目录监听。", "Upload your first illustration, or connect scrapers and watch folders in Admin.")
          }
          action={
            activeTags.length > 0 ? (
              <Button variant="outline" size="sm" onClick={() => applyQuery("")}>
                {t("清除筛选", "Clear filters")}
              </Button>
            ) : hasPermission(user, "upload") ? (
              <Link to="/upload">
                <Button size="sm" className="gap-1.5">
                  <Upload className="h-3.5 w-3.5" />
                  {t("上传作品", "Upload")}
                </Button>
              </Link>
            ) : undefined
          }
        />
      ) : (
        <MasonryGrid
          assets={items}
          fitMode={fitMode}
          activeTags={activeTags}
          onTagClick={addTagToQuery}
          collapseWorks={collapseWorks}
          selectionMode={selectionMode}
          selectedKeys={selectedKeys}
          onToggleSelect={toggleSelectKey}
        />
      )}

      {!randomMode && items.length > 0 && (
        <div ref={sentinelRef} className="flex h-16 items-center justify-center">
          {listQuery.isFetchingNextPage ? (
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          ) : (
            !listQuery.hasNextPage && (
              <span className="flex items-center gap-3 text-[11px] text-muted-foreground/80">
                <span className="h-px w-10 bg-border" />
                {t("已经到底啦", "That's all")}
                <span className="h-px w-10 bg-border" />
              </span>
            )
          )}
        </div>
      )}
    </div>
  );
}
