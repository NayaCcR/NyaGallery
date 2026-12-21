import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bookmark, BookmarkPlus, CalendarClock, ImageOff, Search, X } from "lucide-react";
import { Button, Input, SegmentedControl, SelectMenu, useToast } from "@nayaccr/ui";
import { MasonryGrid, MasonrySkeleton } from "@/components/gallery/masonry-grid";
import { useIsEmbeddedPane } from "@/components/layout/embedded-pane-context";
import { EmptyHint, PageHeading } from "@/components/layout/page";
import { useNyaShell } from "@/components/layout/shell/app-shell";
import { useAuth } from "@/components/providers/auth-provider";
import { useI18n } from "@/components/providers/locale-provider";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

type Granularity = "day" | "month" | "year";

function formatBucket(bucket: string, granularity: Granularity, locale: string): { main: string; sub?: string } {
  const parts = bucket.split("-").map((p) => Number.parseInt(p, 10));
  if (parts.some((p) => Number.isNaN(p))) return { main: bucket };
  const [y, m = 1, d = 1] = parts;
  const date = new Date(y, m - 1, d);
  if (granularity === "year") return { main: String(y) };
  if (granularity === "month") {
    return {
      main: date.toLocaleDateString(locale, { month: "long" }),
      sub: String(y),
    };
  }
  return {
    main: date.toLocaleDateString(locale, { month: "short", day: "numeric" }),
    sub: date.toLocaleDateString(locale, { year: "numeric", weekday: "short" }),
  };
}

export function TimelinePage() {
  const { t, locale } = useI18n();
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [timeField, setTimeField] = useState("ingested_at");
  const [granularity, setGranularity] = useState<Granularity>("day");
  const [queryText, setQueryText] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [viewName, setViewName] = useState("");
  const [savingOpen, setSavingOpen] = useState(false);
  const fitMode = user?.preferences.view_fit ?? "fill";

  const query = useQuery({
    queryKey: ["timeline", timeField, granularity, appliedQuery],
    queryFn: () =>
      api.timeline({
        time_field: timeField,
        granularity,
        q: appliedQuery || undefined,
        limit: 120,
      }),
  });

  const savedViewsQuery = useQuery({
    queryKey: ["timeline", "views"],
    queryFn: () => api.listTimelineViews(),
    enabled: Boolean(user),
  });

  const saveViewMutation = useMutation({
    mutationFn: () =>
      api.saveTimelineView({
        name: viewName.trim(),
        query: appliedQuery,
        time_field: timeField,
        granularity,
      }),
    onSuccess: () => {
      setViewName("");
      setSavingOpen(false);
      void qc.invalidateQueries({ queryKey: ["timeline", "views"] });
      toast({ variant: "success", title: t("时间线视图已保存", "Timeline view saved") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const deleteViewMutation = useMutation({
    mutationFn: (id: string) => api.deleteTimelineView(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["timeline", "views"] }),
  });

  const groups = query.data?.groups || [];
  const savedViews = savedViewsQuery.data || [];
  const isEmbedded = useIsEmbeddedPane();
  const shell = useNyaShell();
  const headingInHeader = Boolean(!isEmbedded && shell?.hasHeaderToolbar);

  return (
    <div className={cn("px-4 pb-10 sm:px-6", headingInHeader ? "pt-2 sm:pt-3" : "pt-6")}>
      <header className="mb-6 space-y-3">
        <PageHeading
          icon={<CalendarClock className="h-5 w-5" />}
          title={t("时间线", "Timeline")}
          count={query.data?.total}
        />
        <div className="ng-toolbar flex-wrap">
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              value={queryText}
              onChange={(e) => setQueryText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") setAppliedQuery(queryText.trim());
              }}
              placeholder={t("按标签筛选时间线（回车生效）", "Filter tags (Enter)")}
              className="ng-search !h-8 !pr-7 !text-xs"
            />
            {queryText && (
              <button
                type="button"
                onClick={() => {
                  setQueryText("");
                  setAppliedQuery("");
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <SelectMenu
            ariaLabel={t("时间轴", "Time axis")}
            prefix={t("时间轴", "Axis")}
            size="sm"
            value={timeField}
            onValueChange={setTimeField}
            options={[
              { value: "ingested_at", label: t("入库时间", "Ingested") },
              { value: "scraped_at", label: t("抓取时间", "Scraped") },
              { value: "uploaded_at", label: t("上传时间", "Uploaded") },
              { value: "published_at", label: t("作品日期", "Published") },
              { value: "captured_at", label: t("拍摄时间", "Captured") },
            ]}
          />
          <span className="ng-toolbar-divider" />
          <SegmentedControl
            ariaLabel={t("分组", "Group by")}
            size="sm"
            value={granularity}
            onValueChange={(v) => setGranularity(v)}
            options={[
              { value: "day", label: t("按日", "Day") },
              { value: "month", label: t("按月", "Month") },
              { value: "year", label: t("按年", "Year") },
            ]}
          />
          {user && (
            <Button size="sm" variant="ghost" className="h-8 px-2.5 text-xs" onClick={() => setSavingOpen((v) => !v)}>
              <BookmarkPlus className="mr-1 h-3.5 w-3.5" />
              {t("保存视图", "Save View")}
            </Button>
          )}
        </div>

        {savingOpen && user && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border/80 bg-card/85 px-3 py-2">
            <Input
              value={viewName}
              onChange={(e) => setViewName(e.target.value)}
              placeholder={t("为当前时间轴与筛选条件命名…", "View name...")}
              className="h-8 w-60 text-xs"
            />
            <Button size="sm" onClick={() => saveViewMutation.mutate()} disabled={!viewName.trim() || saveViewMutation.isPending}>
              {t("确认保存", "Save")}
            </Button>
          </div>
        )}

        {savedViews.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
              <Bookmark className="h-3 w-3" />
              {t("已保存视图", "Saved views")}:
            </span>
            {savedViews.map((v) => (
              <span
                key={v.id}
                className="inline-flex items-center gap-1 rounded-full border border-border/80 bg-card/85 pl-2.5 pr-1.5 py-0.5 text-xs"
              >
                <button
                  type="button"
                  onClick={() => {
                    setTimeField(v.time_field);
                    setGranularity(v.granularity);
                    setQueryText(v.query);
                    setAppliedQuery(v.query);
                  }}
                  className="font-medium hover:text-primary"
                >
                  {v.name}
                </button>
                <button
                  type="button"
                  onClick={() => deleteViewMutation.mutate(v.id)}
                  className="rounded-full p-0.5 text-muted-foreground hover:text-destructive"
                  title={t("删除视图", "Delete view")}
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}
      </header>

      {query.isPending ? (
        <MasonrySkeleton count={10} />
      ) : groups.length === 0 ? (
        <EmptyHint
          icon={<ImageOff className="h-6 w-6" />}
          title={t("时间线暂无内容", "No timeline entries")}
          description={t("换一个时间轴试试，部分作品可能没有该时间字段。", "Try another time axis — some works may not have this timestamp.")}
        />
      ) : (
        <div className="space-y-10">
          {groups.map((group) => {
            const label =
              group.bucket === "unknown" ? { main: t("未知时间", "Unknown") } : formatBucket(group.bucket, granularity, locale);
            return (
              <section key={group.bucket} className="space-y-4">
                <div className="sticky top-2 z-10 flex">
                  <div className="ng-toolbar !gap-2.5 !rounded-full !px-3 !py-1.5">
                    <span className="h-2 w-2 rounded-full bg-primary shadow-[0_0_0_4px_hsl(var(--primary)/0.15)]" />
                    <h2 className="text-sm font-semibold">{label.main}</h2>
                    {label.sub && <span className="text-xs text-muted-foreground">{label.sub}</span>}
                    <span className="ng-count-pill">{group.count}</span>
                  </div>
                </div>
                <MasonryGrid assets={group.items} fitMode={fitMode} collapseWorks={false} />
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
