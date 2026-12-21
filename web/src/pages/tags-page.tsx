import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ArrowRight, BarChart3, Download, LayoutGrid, Plus, Search, Tags } from "lucide-react";
import { Button, Input, SegmentedControl, useToast } from "@nayaccr/ui";
import { EmptyHint, Page, PageHeading, Section } from "@/components/layout/page";
import { useAuth } from "@/components/providers/auth-provider";
import { useI18n } from "@/components/providers/locale-provider";
import { TagChip } from "@/components/ui/tag-chip";
import { api, hasPermission } from "@/lib/api";
import { TAG_CATEGORY_ORDER, tagToneStyle } from "@/lib/tag-style";
import { cn, tagBody } from "@/lib/utils";

export function TagsPage() {
  const { t, locale } = useI18n();
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();

  const [category, setCategory] = useState("all");
  const [view, setView] = useState<"catalog" | "stats">("catalog");
  const [filterText, setFilterText] = useState("");
  const [newName, setNewName] = useState("");
  const [newAliases, setNewAliases] = useState("");
  const [newLabelZh, setNewLabelZh] = useState("");
  const [newImplications, setNewImplications] = useState("");

  const catalogQuery = useQuery({
    queryKey: ["tags", "list", "all"],
    queryFn: () => api.listTags(),
  });

  const statsQuery = useQuery({
    queryKey: ["tags", "stats", category],
    queryFn: () => api.tagStats(120, category === "all" ? undefined : category),
    enabled: view === "stats",
  });

  const createMutation = useMutation({
    mutationFn: () =>
      api.createTag({
        name: newName.trim(),
        aliases: newAliases
          .split(/[,，]/)
          .map((s) => s.trim())
          .filter(Boolean),
        labels: newLabelZh.trim() ? { "zh-CN": newLabelZh.trim() } : undefined,
        implications: newImplications
          .split(/[\s,]+/)
          .map((s) => s.trim())
          .filter(Boolean),
      }),
    onSuccess: () => {
      setNewName("");
      setNewAliases("");
      setNewLabelZh("");
      setNewImplications("");
      void qc.invalidateQueries({ queryKey: ["tags"] });
      toast({ variant: "success", title: t("标签已添加到目录", "Tag created") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const allTags = catalogQuery.data?.tags || [];
  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const tag of allTags) counts.set(tag.category, (counts.get(tag.category) || 0) + 1);
    const names = new Set([...(catalogQuery.data?.categories || []).map((c) => c.name), ...counts.keys()]);
    return [...names]
      .map((name) => ({ name, count: counts.get(name) || 0 }))
      .sort((a, b) => orderIndex(a.name) - orderIndex(b.name));
  }, [allTags, catalogQuery.data?.categories]);

  const tags = allTags.filter((item) => {
    if (category !== "all" && item.category !== category) return false;
    if (!filterText.trim()) return true;
    const needle = filterText.trim().toLowerCase();
    return (
      item.name.toLowerCase().includes(needle) ||
      item.aliases.some((a) => a.toLowerCase().includes(needle)) ||
      Object.values(item.labels || {}).some((l) => l.toLowerCase().includes(needle))
    );
  });

  const stats = (statsQuery.data || []).filter((item) =>
    filterText.trim() ? item.name.toLowerCase().includes(filterText.trim().toLowerCase()) : true
  );
  const maxCount = Math.max(1, ...stats.map((s) => s.count));
  const searchTag = (tag: string) => void navigate({ to: "/", search: { q: tag } });

  return (
    <Page width="default">
      <PageHeading
        icon={<Tags className="h-5 w-5" />}
        title={t("标签目录", "Tag Catalog")}
        count={allTags.length}
        description={t("别名、蕴含关系与多语种名称，点击任意标签即可在画廊中筛选。", "Aliases, implications and localized names — click any tag to filter the gallery.")}
        actions={
          <div className="flex items-center gap-1.5">
            <a href={api.exportTagsUrl("csv")} download="nyagallery-tags.csv">
              <Button variant="outline" size="sm">
                <Download className="mr-1.5 h-3.5 w-3.5" />
                {t("导出 CSV", "Export CSV")}
              </Button>
            </a>
            <a href={api.exportTagsUrl("json")} download="nyagallery-tags.json">
              <Button variant="outline" size="sm">
                <Download className="mr-1.5 h-3.5 w-3.5" />
                JSON
              </Button>
            </a>
          </div>
        }
      />

      {hasPermission(user, "edit_tags") && (
        <Section icon={<Plus className="h-4 w-4" />} title={t("新建标签", "New tag")} bodyClassName="space-y-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="character:hatsune_miku" />
            <Input value={newLabelZh} onChange={(e) => setNewLabelZh(e.target.value)} placeholder={t("中文名（可选）", "zh-CN label (optional)")} />
            <Input value={newAliases} onChange={(e) => setNewAliases(e.target.value)} placeholder={t("别名，逗号分隔：初音未来, miku", "Aliases, comma separated")} />
            <Input value={newImplications} onChange={(e) => setNewImplications(e.target.value)} placeholder={t("蕴含标签：series:vocaloid", "Implies: series:vocaloid")} />
          </div>
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] text-muted-foreground">{t("名称需包含分类前缀，如 character: / series:", "Name must include a category prefix, e.g. character:")}</p>
            <Button size="sm" onClick={() => createMutation.mutate()} disabled={!newName.includes(":") || createMutation.isPending}>
              <Plus className="mr-1.5 h-3.5 w-3.5" />
              {t("创建", "Create")}
            </Button>
          </div>
        </Section>
      )}

      <div className="space-y-3">
        <div className="ng-toolbar">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder={t("搜索标签名、别名或中文名…", "Search names, aliases or labels…")}
              className="ng-search !pr-3"
            />
          </div>
          <SegmentedControl
            ariaLabel={t("视图", "View")}
            size="sm"
            value={view}
            onValueChange={setView}
            options={[
              { value: "catalog", label: t("目录", "Catalog"), icon: <LayoutGrid className="h-3.5 w-3.5" /> },
              { value: "stats", label: t("热度", "Usage"), icon: <BarChart3 className="h-3.5 w-3.5" /> },
            ]}
          />
        </div>

        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setCategory("all")}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors",
              category === "all" ? "bg-foreground text-background" : "bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground"
            )}
          >
            {t("全部", "All")}
            <span className="ng-num opacity-70">{allTags.length}</span>
          </button>
          {categoryCounts.filter((c) => c.count > 0 || c.name === category).map((c) => (
            <button
              key={c.name}
              type="button"
              onClick={() => setCategory(c.name)}
              style={tagToneStyle(c.name)}
              className={cn(
                "ng-tag ng-tag-interactive inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-xs font-medium",
                category === c.name && "ng-tag-active"
              )}
            >
              <span className="ng-tag-dot" />
              {c.name}
              <span className="ng-num opacity-60">{c.count}</span>
            </button>
          ))}
        </div>
      </div>

      {view === "catalog" ? (
        catalogQuery.isLoading ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 9 }).map((_, i) => (
              <div key={i} className="skeleton h-24 rounded-2xl" />
            ))}
          </div>
        ) : tags.length === 0 ? (
          <EmptyHint icon={<Tags className="h-6 w-6" />} title={t("没有匹配的标签", "No matching tags")} />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {tags.map((tag) => {
              const label = tag.labels?.[locale] || tag.labels?.["zh-CN"];
              return (
                <button
                  key={tag.name}
                  type="button"
                  onClick={() => searchTag(tag.name)}
                  style={tagToneStyle(tag.category)}
                  className="ng-surface ng-surface-hover group relative overflow-hidden p-4 text-left"
                >
                  <span aria-hidden className="absolute inset-y-0 left-0 w-1" style={{ background: "hsl(var(--tag))" }} />
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold">{label || tagBody(tag.name)}</p>
                      <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">{tag.name}</p>
                    </div>
                    <ArrowRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                  </div>
                  {(tag.aliases.length > 0 || tag.implications.length > 0) && (
                    <div className="mt-3 flex flex-wrap items-center gap-1">
                      {tag.aliases.slice(0, 4).map((a) => (
                        <span key={a} className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                          {a}
                        </span>
                      ))}
                      {tag.implications.map((imp) => (
                        <span key={imp} className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                          <ArrowRight className="h-3 w-3" />
                          <TagChip tag={imp} size="xs" />
                        </span>
                      ))}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        )
      ) : statsQuery.isLoading ? (
        <div className="skeleton h-64 rounded-2xl" />
      ) : stats.length === 0 ? (
        <EmptyHint icon={<BarChart3 className="h-6 w-6" />} title={t("暂无使用统计", "No usage data yet")} />
      ) : (
        <div className="ng-surface divide-y divide-border/50 overflow-hidden">
          {stats.map((item, idx) => (
            <button
              key={item.name}
              type="button"
              onClick={() => searchTag(item.name)}
              style={tagToneStyle(item.category)}
              className="group relative flex w-full items-center gap-3 px-4 py-2.5 text-left text-xs hover:bg-muted/40"
            >
              <span className="ng-num w-6 shrink-0 text-right text-muted-foreground">{idx + 1}</span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="ng-tag-dot" />
                  <span className="truncate font-medium">{item.labels?.[locale] || tagBody(item.name)}</span>
                  <span className="truncate font-mono text-[11px] text-muted-foreground">{item.name}</span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full transition-[width] duration-700"
                    style={{ width: `${Math.max(2, (item.count / maxCount) * 100)}%`, background: "hsl(var(--tag) / 0.75)" }}
                  />
                </div>
              </div>
              <span className="ng-num w-12 shrink-0 text-right text-sm font-semibold">{item.count}</span>
            </button>
          ))}
        </div>
      )}
    </Page>
  );
}

function orderIndex(cat: string): number {
  const idx = TAG_CATEGORY_ORDER.indexOf(cat);
  return idx === -1 ? TAG_CATEGORY_ORDER.length : idx;
}
