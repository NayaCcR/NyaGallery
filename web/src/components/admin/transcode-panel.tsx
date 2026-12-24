import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  Eye,
  Film,
  ImageOff,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  X,
  XCircle,
} from "lucide-react";
import { Badge, Button, Card, CardContent, Input, useToast } from "@nayaccr/ui";
import { useI18n } from "@/components/providers/locale-provider";
import { api } from "@/lib/api";
import type { TranscodeJob } from "@/lib/types";
import { cn, formatBytes, formatDate, isVideoAsset } from "@/lib/utils";

type StatusFilter = "all" | "failed" | "active" | "succeeded";
type PreviewVariant = "preview" | "thumb" | "original";

const CARD = "border-border/80 bg-card/85";

function getDisplayFilename(job: TranscodeJob): string {
  const pathBase = job.original_path ? job.original_path.split("/").pop() || "" : "";
  let ext = "";
  if (pathBase.toLowerCase().endsWith(".ugoira.zip")) {
    ext = ".ugoira.zip";
  } else {
    const dot = pathBase.lastIndexOf(".");
    if (dot > 0) ext = pathBase.slice(dot);
  }
  const rawName = (job.original_filename || "").trim();
  if (rawName) {
    if (ext && !rawName.toLowerCase().endsWith(ext.toLowerCase()) && !rawName.includes(".")) {
      return `${rawName}${ext}`;
    }
    return rawName;
  }
  if (pathBase) return pathBase;
  if (job.title?.trim()) return job.title.trim();
  return job.asset_key;
}

function getFileExtBadge(path?: string): string | null {
  if (!path) return null;
  const clean = path.split("?")[0] || "";
  const dot = clean.lastIndexOf(".");
  if (dot < 0 || dot === clean.length - 1) return null;
  return clean.slice(dot + 1).toUpperCase();
}

function buildVariantURL(job: TranscodeJob, variant: PreviewVariant): string {
  const base =
    variant === "preview"
      ? job.preview_api_url || `/api/v1/assets/${encodeURIComponent(job.asset_key)}/file?variant=preview`
      : variant === "thumb"
        ? job.thumb_api_url || `/api/v1/assets/${encodeURIComponent(job.asset_key)}/file?variant=thumb`
        : job.original_api_url || `/api/v1/assets/${encodeURIComponent(job.asset_key)}/file?variant=original`;
  const sep = base.includes("?") ? "&" : "?";
  const cacheBust = `${job.attempts}-${job.finished_at ?? job.status}`;
  return `${base}${sep}v=${encodeURIComponent(cacheBust)}`;
}

export function TranscodePanel() {
  const { t } = useI18n();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [searchText, setSearchText] = useState("");
  const [hoveredJobId, setHoveredJobId] = useState<string | null>(null);
  const [steppedJobId, setSteppedJobId] = useState<string | null>(null);
  const [variant, setVariant] = useState<PreviewVariant>("preview");
  // Ordered list of selected job IDs; the tail is always the "last selected" (当前图片).
  const [selectionOrder, setSelectionOrder] = useState<string[]>([]);
  const [retryingIds, setRetryingIds] = useState<Set<string>>(() => new Set());
  const lastClickedIdxRef = useRef<number | null>(null);

  const selectedIds = useMemo(() => new Set(selectionOrder), [selectionOrder]);
  const lastSelectedId = selectionOrder.length > 0 ? selectionOrder[selectionOrder.length - 1] : null;

  const [mediaLoadState, setMediaLoadState] = useState<{
    url: string;
    status: "loading" | "loaded" | "error";
    naturalWidth?: number;
    naturalHeight?: number;
  }>({ url: "", status: "loading" });

  const mediaStatusQuery = useQuery({
    queryKey: ["media", "status"],
    queryFn: () => api.mediaStatus(),
  });

  const jobsQuery = useQuery({
    queryKey: ["transcode", "jobs"],
    queryFn: () => api.listTranscodeJobs({ limit: 200 }),
    refetchInterval: (q) =>
      q.state.data?.some((j) => j.status === "pending" || j.status === "running") ? 2000 : false,
  });

  const jobs = jobsQuery.data ?? [];

  const counts = useMemo(() => {
    let failed = 0;
    let active = 0;
    let succeeded = 0;
    let pending = 0;
    for (const j of jobs) {
      if (j.status === "failed") failed++;
      else if (j.status === "succeeded") succeeded++;
      else {
        active++;
        if (j.status === "pending") pending++;
      }
    }
    return { all: jobs.length, failed, active, succeeded, pending };
  }, [jobs]);

  const filteredJobs = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return jobs.filter((job) => {
      if (statusFilter === "failed" && job.status !== "failed") return false;
      if (statusFilter === "succeeded" && job.status !== "succeeded") return false;
      if (statusFilter === "active" && job.status !== "pending" && job.status !== "running") return false;
      if (!q) return true;
      const name = getDisplayFilename(job).toLowerCase();
      return (
        name.includes(q) ||
        job.asset_key.toLowerCase().includes(q) ||
        (job.title || "").toLowerCase().includes(q) ||
        (job.error_message || "").toLowerCase().includes(q)
      );
    });
  }, [jobs, statusFilter, searchText]);

  // Prune stale selected IDs if jobs list changes, preserving selection order.
  useEffect(() => {
    if (selectionOrder.length === 0) return;
    const valid = new Set(jobs.map((j) => j.id));
    const next = selectionOrder.filter((id) => valid.has(id));
    if (next.length !== selectionOrder.length) {
      setSelectionOrder(next);
    }
  }, [jobs, selectionOrder]);

  // Right pane strictly shows ONLY a single image:
  // 1) filename being hovered (live hover preview),
  // 2) otherwise the last selected item (最后一个选中的多选框 = 当前图片),
  // 3) or stepped / first item fallback when nothing is selected yet.
  const { activeJob, previewMode } = useMemo<{
    activeJob: TranscodeJob | null;
    previewMode: "hover" | "selected" | "step" | "fallback";
  }>(() => {
    if (hoveredJobId) {
      const hovered = jobs.find((j) => j.id === hoveredJobId);
      if (hovered) {
        return {
          activeJob: hovered,
          previewMode: hovered.id === lastSelectedId ? "selected" : "hover",
        };
      }
    }
    if (steppedJobId) {
      const stepped = jobs.find((j) => j.id === steppedJobId);
      if (stepped) {
        return {
          activeJob: stepped,
          previewMode: stepped.id === lastSelectedId ? "selected" : "step",
        };
      }
    }
    if (lastSelectedId) {
      const selected = jobs.find((j) => j.id === lastSelectedId);
      if (selected) return { activeJob: selected, previewMode: "selected" };
    }
    return { activeJob: filteredJobs[0] ?? jobs[0] ?? null, previewMode: "fallback" };
  }, [filteredJobs, hoveredJobId, jobs, lastSelectedId, steppedJobId]);

  const activeIndexInFiltered = useMemo(() => {
    if (!activeJob) return -1;
    return filteredJobs.findIndex((j) => j.id === activeJob.id);
  }, [activeJob, filteredJobs]);

  const mediaUrl = activeJob ? buildVariantURL(activeJob, variant) : "";

  useEffect(() => {
    if (!mediaUrl) return;
    setMediaLoadState({ url: mediaUrl, status: "loading" });
  }, [mediaUrl]);

  // Keyboard up/down stepping when inspecting in the queue (ignored inside inputs).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      if (filteredJobs.length === 0) return;
      if (e.key === "ArrowDown" || e.key === "j") {
        e.preventDefault();
        const nextIdx = activeIndexInFiltered < 0 ? 0 : Math.min(filteredJobs.length - 1, activeIndexInFiltered + 1);
        setSteppedJobId(filteredJobs[nextIdx].id);
      } else if (e.key === "ArrowUp" || e.key === "k") {
        e.preventDefault();
        const prevIdx = activeIndexInFiltered < 0 ? 0 : Math.max(0, activeIndexInFiltered - 1);
        setSteppedJobId(filteredJobs[prevIdx].id);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeIndexInFiltered, filteredJobs]);

  const retrySingleMutation = useMutation({
    mutationFn: (id: string) => api.retryTranscodeJob(id),
    onMutate: (id) => {
      setRetryingIds((prev) => new Set(prev).add(id));
    },
    onSuccess: (updated) => {
      void qc.invalidateQueries({ queryKey: ["transcode", "jobs"] });
      toast({
        variant: "success",
        title: t("已重新加入转码队列", "Requeued transcode job"),
        description: getDisplayFilename(updated),
      });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
    onSettled: (_data, _err, id) => {
      setRetryingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    },
  });

  const retrySelectedMutation = useMutation({
    mutationFn: (ids: string[]) => api.retrySelectedTranscodes(ids),
    onSuccess: (res) => {
      setSelectionOrder([]);
      setSteppedJobId(null);
      void qc.invalidateQueries({ queryKey: ["transcode", "jobs"] });
      toast({
        variant: "success",
        title: t(`已重新入队 ${res.requeued} 个所选任务`, `Requeued ${res.requeued} selected job(s)`),
      });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const retryFailedMutation = useMutation({
    mutationFn: () => api.retryFailedTranscodes(),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ["transcode", "jobs"] });
      toast({
        variant: "success",
        title: t(`已重新入队 ${res.requeued} 个失败任务`, `Requeued ${res.requeued} failed job(s)`),
      });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const cancelPendingMutation = useMutation({
    mutationFn: () => api.cancelPendingTranscodes(),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ["transcode", "jobs"] });
      toast({
        variant: "success",
        title: t(`已取消 ${res.cancelled} 个排队任务`, `Cancelled ${res.cancelled} pending job(s)`),
      });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const allFilteredSelected =
    filteredJobs.length > 0 && filteredJobs.every((j) => selectedIds.has(j.id));
  const someFilteredSelected =
    filteredJobs.some((j) => selectedIds.has(j.id)) && !allFilteredSelected;

  const masterCheckboxRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (masterCheckboxRef.current) {
      masterCheckboxRef.current.indeterminate = someFilteredSelected;
    }
  }, [someFilteredSelected]);

  const toggleSelectAllFiltered = () => {
    setSteppedJobId(null);
    setSelectionOrder((prev) => {
      if (allFilteredSelected) {
        const drop = new Set(filteredJobs.map((j) => j.id));
        return prev.filter((id) => !drop.has(id));
      }
      const existing = new Set(prev);
      const added: string[] = [];
      for (const j of filteredJobs) {
        if (!existing.has(j.id)) added.push(j.id);
      }
      return [...prev, ...added];
    });
  };

  const toggleSelectOne = (jobId: string, idx: number, shiftKey: boolean) => {
    setSteppedJobId(null);
    setSelectionOrder((prev) => {
      const existing = new Set(prev);
      if (shiftKey && lastClickedIdxRef.current !== null && idx >= 0) {
        const anchor = lastClickedIdxRef.current;
        const step = anchor <= idx ? 1 : -1;
        const shouldSelect = !existing.has(jobId);
        const rangeIds: string[] = [];
        for (let i = anchor; step > 0 ? i <= idx : i >= idx; i += step) {
          const item = filteredJobs[i];
          if (item) rangeIds.push(item.id);
        }
        if (shouldSelect) {
          const rangeSet = new Set(rangeIds);
          // Place the range at the tail ending with the clicked item so it becomes the last selected.
          return [...prev.filter((id) => !rangeSet.has(id)), ...rangeIds];
        }
        const drop = new Set(rangeIds);
        return prev.filter((id) => !drop.has(id));
      }
      if (existing.has(jobId)) {
        return prev.filter((id) => id !== jobId);
      }
      return [...prev, jobId];
    });
    if (idx >= 0) {
      lastClickedIdxRef.current = idx;
    }
  };

  const selectAllFailed = () => {
    setSteppedJobId(null);
    const failedIds = jobs.filter((j) => j.status === "failed").map((j) => j.id);
    setSelectionOrder(failedIds);
  };

  const stepActive = (delta: -1 | 1) => {
    if (filteredJobs.length === 0) return;
    if (activeIndexInFiltered < 0) {
      setSteppedJobId(filteredJobs[0].id);
      return;
    }
    const next = Math.max(0, Math.min(filteredJobs.length - 1, activeIndexInFiltered + delta));
    setSteppedJobId(filteredJobs[next].id);
  };

  const retryButtonStyle = (status: TranscodeJob["status"]) => {
    if (status === "failed") {
      return "border-destructive/60 bg-destructive/15 text-destructive shadow-xs hover:bg-destructive hover:text-destructive-foreground font-medium opacity-100";
    }
    if (status === "succeeded") {
      return "border-border/70 bg-background/60 text-muted-foreground opacity-45 group-hover:opacity-75 hover:!opacity-100 hover:border-primary/40 hover:bg-accent/60 hover:text-foreground";
    }
    if (status === "running") {
      return "border-primary/35 bg-primary/10 text-primary opacity-65";
    }
    return "border-border/70 bg-background/60 text-muted-foreground opacity-65 hover:opacity-100 hover:text-foreground";
  };

  const statusMeta = (job: TranscodeJob) => {
    switch (job.status) {
      case "succeeded":
        return { variant: "success" as const, label: t("正常", "OK") };
      case "failed":
        return { variant: "destructive" as const, label: t("失败", "Failed") };
      case "running":
        return { variant: "primary" as const, label: `${t("转码中", "Running")} ${job.progress}%` };
      default:
        return { variant: "warning" as const, label: t("排队中", "Pending") };
    }
  };

  const activeHasPreviewOutput = Boolean(activeJob?.preview_path);
  const activeHasThumbOutput = Boolean(activeJob?.thumb_path);
  const activeIsVideo = activeJob ? isVideoAsset(activeJob) : false;
  // Videos have image posters for preview/thumb when transcoded; original (or fallback when not yet transcoded) is <video>.
  const renderAsVideo =
    activeIsVideo &&
    (variant === "original" ||
      (variant === "preview" && !activeHasPreviewOutput) ||
      (variant === "thumb" && !activeHasThumbOutput));

  const currentOutputBadge = useMemo(() => {
    if (!activeJob) return null;
    if (variant === "original") {
      const ext = getFileExtBadge(activeJob.original_path) || activeJob.mime_type || "ORIG";
      return {
        tone: "neutral" as const,
        text: t(`原图 · ${ext}`, `Original · ${ext}`),
      };
    }
    if (variant === "preview") {
      if (activeJob.preview_path) {
        const ext = getFileExtBadge(activeJob.preview_path) || activeJob.target_format.toUpperCase();
        return {
          tone: "ok" as const,
          text: t(`已转码预览 · ${ext}`, `Transcoded Preview · ${ext}`),
        };
      }
      return {
        tone: "warn" as const,
        text: t("暂无转码预览 · 回退显示原图", "No preview output · showing original"),
      };
    }
    if (activeJob.thumb_path) {
      const ext = getFileExtBadge(activeJob.thumb_path) || "THUMB";
      return {
        tone: "ok" as const,
        text: t(`已转码缩略图 · ${ext}`, `Transcoded Thumb · ${ext}`),
      };
    }
    return {
      tone: "warn" as const,
      text: t("暂无缩略图 · 回退显示原图", "No thumb output · showing original"),
    };
  }, [activeJob, t, variant]);

  return (
    <div className="space-y-4">
      {/* FFmpeg Engine & Global Queue Bar */}
      <Card className={cn(CARD, "p-3.5 text-xs")}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-2">
              <p className="text-sm font-semibold">{t("FFmpeg 转码引擎", "FFmpeg Engine")}</p>
              <Badge variant={mediaStatusQuery.data?.available ? "success" : "warning"}>
                {mediaStatusQuery.data?.available ? t("就绪", "Ready") : t("未安装", "Missing")}
              </Badge>
              {counts.active > 0 && (
                <Badge variant="primary" className="gap-1">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  {t(`进行中 ${counts.active}`, `${counts.active} Active`)}
                </Badge>
              )}
            </div>
            <p className="truncate font-mono text-[11px] text-muted-foreground">
              {mediaStatusQuery.data?.available
                ? `${mediaStatusQuery.data.path} · ${mediaStatusQuery.data.version}`
                : t(
                    "未检测到 ffmpeg，请安装至系统 PATH 或放置到 storage/tools/ffmpeg",
                    "ffmpeg not detected in PATH or storage/tools/ffmpeg"
                  )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => void jobsQuery.refetch()}
              disabled={jobsQuery.isFetching}
            >
              <RefreshCw className={cn("mr-1.5 h-3.5 w-3.5", jobsQuery.isFetching && "animate-spin")} />
              {t("刷新", "Refresh")}
            </Button>
            <Button
              size="sm"
              variant={counts.failed > 0 ? "destructive" : "outline"}
              onClick={() => retryFailedMutation.mutate()}
              disabled={retryFailedMutation.isPending || counts.failed === 0}
            >
              <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
              {t("重试全部失败", "Retry All Failed")}
              {counts.failed > 0 && <span className="ml-1 opacity-85">({counts.failed})</span>}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => cancelPendingMutation.mutate()}
              disabled={cancelPendingMutation.isPending || counts.pending === 0}
            >
              <XCircle className="mr-1.5 h-3.5 w-3.5" />
              {t("取消排队", "Cancel Pending")}
              {counts.pending > 0 && <span className="ml-1 opacity-85">({counts.pending})</span>}
            </Button>
          </div>
        </div>
      </Card>

      {/* Split-View Workspace: Left Multi-Select Queue | Right Single Current-Image Inspector */}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.12fr)_minmax(21rem,0.88fr)] lg:items-start">
        {/* LEFT COLUMN: Multi-Select Transcode Queue */}
        <Card className={cn(CARD, "overflow-hidden")}>
          {/* Filter + Search Header */}
          <div className="space-y-2.5 border-b border-border/70 bg-muted/25 px-3.5 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    { id: "all", label: t("全部", "All"), count: counts.all },
                    { id: "failed", label: t("失败", "Failed"), count: counts.failed },
                    { id: "active", label: t("进行中", "Active"), count: counts.active },
                    { id: "succeeded", label: t("正常", "Normal"), count: counts.succeeded },
                  ] as const
                ).map((tab) => {
                  const selected = statusFilter === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setStatusFilter(tab.id)}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors",
                        selected
                          ? tab.id === "failed"
                            ? "bg-destructive/15 text-destructive ring-1 ring-destructive/35"
                            : "bg-primary/14 text-primary ring-1 ring-primary/30"
                          : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                      )}
                    >
                      <span>{tab.label}</span>
                      <span
                        className={cn(
                          "rounded-full px-1.5 py-0.2 text-[10px] tabular-nums",
                          selected ? "bg-background/70" : "bg-muted"
                        )}
                      >
                        {tab.count}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="relative w-full sm:w-48">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder={t("筛选文件名 / 报错…", "Filter filename / error…")}
                  className="h-7 pl-8 pr-7 text-xs"
                />
                {searchText && (
                  <button
                    type="button"
                    onClick={() => setSearchText("")}
                    aria-label={t("清空筛选", "Clear filter")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>

            {/* Multi-select Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2.5">
                <label className="inline-flex cursor-pointer select-none items-center gap-2 text-muted-foreground hover:text-foreground">
                  <input
                    ref={masterCheckboxRef}
                    type="checkbox"
                    checked={allFilteredSelected}
                    onChange={toggleSelectAllFiltered}
                    disabled={filteredJobs.length === 0}
                    className="h-4 w-4 cursor-pointer rounded border-border accent-primary"
                  />
                  <span>
                    {selectedIds.size > 0
                      ? t(`已勾选 ${selectedIds.size} 项`, `${selectedIds.size} selected`)
                      : t("全选当前列表", "Select all")}
                  </span>
                </label>

                {counts.failed > 0 && (
                  <button
                    type="button"
                    onClick={selectAllFailed}
                    className="rounded-md border border-destructive/35 bg-destructive/10 px-2 py-0.5 text-[11px] font-medium text-destructive transition-colors hover:bg-destructive/20"
                  >
                    {t(`仅选失败 (${counts.failed})`, `Select failed (${counts.failed})`)}
                  </button>
                )}

                {selectedIds.size > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectionOrder([]);
                      setSteppedJobId(null);
                    }}
                    className="text-[11px] text-muted-foreground hover:text-foreground hover:underline"
                  >
                    {t("取消勾选", "Clear")}
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                {selectedIds.size > 0 ? (
                  <Button
                    size="sm"
                    className="h-7 px-2.5 text-xs"
                    disabled={retrySelectedMutation.isPending}
                    onClick={() => retrySelectedMutation.mutate(selectionOrder)}
                  >
                    {retrySelectedMutation.isPending ? (
                      <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                    )}
                    {t(`重试所选 (${selectedIds.size})`, `Retry Selected (${selectedIds.size})`)}
                  </Button>
                ) : (
                  <span className="hidden text-[11px] text-muted-foreground sm:inline">
                    {t("点击任意行勾选并锁定预览 · 悬停文件名即看", "Click row to select & pin · hover filename to preview")}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Queue Rows */}
          <CardContent className="max-h-[calc(100vh-17.5rem)] min-h-[18rem] divide-y divide-border/60 overflow-y-auto p-0">
            {jobsQuery.isLoading ? (
              <div className="flex items-center justify-center gap-2 p-10 text-xs text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                {t("正在加载转码队列…", "Loading transcode queue…")}
              </div>
            ) : filteredJobs.length === 0 ? (
              <div className="p-10 text-center text-xs text-muted-foreground">
                {jobs.length === 0
                  ? t("暂无转码任务记录", "No transcode jobs yet")
                  : t("当前筛选条件下没有匹配的转码任务", "No transcode jobs match current filter")}
              </div>
            ) : (
              filteredJobs.map((job, idx) => {
                const isLastSelected = lastSelectedId === job.id;
                const isPreviewed = activeJob?.id === job.id;
                const isChecked = selectedIds.has(job.id);
                const isRetrying = retryingIds.has(job.id);
                const isRunning = job.status === "running";
                const displayName = getDisplayFilename(job);
                const meta = statusMeta(job);

                return (
                  <div
                    key={job.id}
                    onClick={(e) => toggleSelectOne(job.id, idx, e.shiftKey)}
                    className={cn(
                      "group relative flex cursor-pointer select-none items-center gap-2.5 px-3.5 py-2.5 text-xs transition-colors",
                      isLastSelected
                        ? "bg-primary/12 before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-primary"
                        : isChecked
                          ? "bg-accent/35 hover:bg-accent/50"
                          : isPreviewed
                            ? "bg-muted/55"
                            : "hover:bg-muted/45"
                    )}
                  >
                    {/* Multi-select checkbox (click row or checkbox toggles selection) */}
                    <input
                      type="checkbox"
                      checked={isChecked}
                      aria-label={t(`选择 ${displayName}`, `Select ${displayName}`)}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleSelectOne(job.id, idx, e.shiftKey);
                      }}
                      onChange={() => {
                        // State is updated via onClick so Shift+Click range selection works reliably.
                      }}
                      className="h-4 w-4 shrink-0 cursor-pointer rounded border-border accent-primary"
                    />

                    {/* Filename & Metadata Hover Trigger -> live hover preview; clicking selects row */}
                    <div
                      onMouseEnter={() => setHoveredJobId(job.id)}
                      onMouseLeave={() => setHoveredJobId((cur) => (cur === job.id ? null : cur))}
                      className="min-w-0 flex-1 py-0.5"
                    >
                      <div className="flex items-center gap-1.5">
                        <span
                          className={cn(
                            "truncate font-medium transition-colors",
                            isLastSelected
                              ? "text-primary"
                              : job.status === "failed"
                                ? "text-foreground group-hover:text-destructive"
                                : "text-foreground group-hover:text-primary"
                          )}
                          title={displayName}
                        >
                          {displayName}
                        </span>
                        {isPreviewed && (
                          <Eye
                            className={cn(
                              "h-3 w-3 shrink-0",
                              isLastSelected ? "text-primary" : "text-muted-foreground"
                            )}
                            aria-hidden="true"
                          />
                        )}
                        {isVideoAsset(job) && (
                          <Film className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                        )}
                      </div>

                      {job.error_message ? (
                        <p className="mt-0.5 truncate text-[11px] text-destructive" title={job.error_message}>
                          {job.error_message}
                        </p>
                      ) : (
                        <p className="mt-0.5 flex items-center gap-1.5 truncate font-mono text-[11px] text-muted-foreground">
                          <span className="truncate">{job.asset_key}</span>
                          {job.width && job.height ? (
                            <span className="shrink-0 opacity-80">
                              · {job.width}×{job.height}
                            </span>
                          ) : null}
                          {job.file_size ? (
                            <span className="shrink-0 opacity-80">· {formatBytes(job.file_size)}</span>
                          ) : null}
                        </p>
                      )}
                    </div>

                    {/* Format & Status Badges */}
                    <div className="hidden shrink-0 items-center gap-1.5 sm:flex">
                      <Badge className="uppercase">{job.target_format}</Badge>
                      <Badge variant={meta.variant} className="tabular-nums">
                        {meta.label}
                      </Badge>
                    </div>
                    <div className="flex shrink-0 items-center sm:hidden">
                      <Badge variant={meta.variant} className="tabular-nums">
                        {meta.label}
                      </Badge>
                    </div>

                    {/* Single-file Retry Button on EVERY file */}
                    <button
                      type="button"
                      disabled={isRunning || isRetrying}
                      onClick={(e) => {
                        e.stopPropagation();
                        retrySingleMutation.mutate(job.id);
                      }}
                      title={
                        isRunning
                          ? t("正在转码中", "Currently transcoding")
                          : job.status === "failed"
                            ? t("转码失败，点击重试此文件", "Transcode failed — click to retry this file")
                            : t("重新转码此文件", "Re-transcode this file")
                      }
                      className={cn(
                        "inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border px-2 text-[11px] transition-all disabled:pointer-events-none",
                        retryButtonStyle(job.status)
                      )}
                    >
                      {isRunning || isRetrying ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <RotateCcw className="h-3 w-3" />
                      )}
                      <span className="hidden sm:inline">{t("重试", "Retry")}</span>
                    </button>
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>

        {/* RIGHT COLUMN: Sticky Single-Image Inspector ("右边永远只显示‘当前图片’") */}
        <Card className={cn(CARD, "overflow-hidden lg:sticky lg:top-20")}>
          {!activeJob ? (
            <div className="flex min-h-[24rem] flex-col items-center justify-center gap-2 p-8 text-center text-xs text-muted-foreground">
              <Sparkles className="h-6 w-6 opacity-50" />
              <p>{t("暂无可预览的转码文件", "No transcode item to inspect")}</p>
            </div>
          ) : (
            <div className="flex flex-col">
              {/* Current Image Header */}
              <div className="flex items-start justify-between gap-2 border-b border-border/70 bg-muted/25 px-3.5 py-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge
                      variant={previewMode === "hover" ? "warning" : "primary"}
                      className="text-[10px]"
                    >
                      {previewMode === "hover"
                        ? t("悬停预览", "Hover Preview")
                        : previewMode === "selected"
                          ? t("当前图片", "Current Image")
                          : t("当前图片 · 未选中", "Preview · Unselected")}
                    </Badge>
                    <Badge variant={statusMeta(activeJob).variant} className="text-[10px] tabular-nums">
                      {statusMeta(activeJob).label}
                    </Badge>
                    {activeIndexInFiltered >= 0 && (
                      <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                        {activeIndexInFiltered + 1} / {filteredJobs.length}
                      </span>
                    )}
                  </div>
                  <p
                    className="truncate text-sm font-semibold text-foreground"
                    title={getDisplayFilename(activeJob)}
                  >
                    {getDisplayFilename(activeJob)}
                  </p>
                </div>

                {/* Check toggle + Prev / Next quick QA steppers */}
                <div className="flex shrink-0 items-center gap-1">
                  <label
                    className="mr-1 inline-flex h-7 cursor-pointer select-none items-center gap-1.5 rounded-lg border border-border/70 bg-background/70 px-2 text-[11px] text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
                    title={t("勾选 / 取消勾选此文件", "Toggle selection for this file")}
                  >
                    <input
                      type="checkbox"
                      checked={selectedIds.has(activeJob.id)}
                      onChange={() => toggleSelectOne(activeJob.id, activeIndexInFiltered, false)}
                      className="h-3.5 w-3.5 cursor-pointer rounded border-border accent-primary"
                    />
                    <span className="hidden sm:inline">
                      {selectedIds.has(activeJob.id) ? t("已选", "Selected") : t("选中", "Select")}
                    </span>
                  </label>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 w-7 p-0"
                    onClick={() => stepActive(-1)}
                    disabled={filteredJobs.length <= 1 || activeIndexInFiltered <= 0}
                    title={t("上一张 (↑)", "Previous (↑)")}
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 w-7 p-0"
                    onClick={() => stepActive(1)}
                    disabled={
                      filteredJobs.length <= 1 ||
                      (activeIndexInFiltered >= 0 && activeIndexInFiltered >= filteredJobs.length - 1)
                    }
                    title={t("下一张 (↓)", "Next (↓)")}
                  >
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>

              {/* Variant Switcher & Output Verification Badge */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-3.5 py-2 text-[11px]">
                <div className="inline-flex rounded-lg border border-border/70 bg-muted/40 p-0.5">
                  {(
                    [
                      { id: "preview", label: t("转码预览", "Preview") },
                      { id: "thumb", label: t("缩略图", "Thumb") },
                      { id: "original", label: t("原图对比", "Original") },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setVariant(opt.id)}
                      className={cn(
                        "rounded-md px-2.5 py-1 font-medium transition-colors",
                        variant === opt.id
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {currentOutputBadge && (
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium",
                      currentOutputBadge.tone === "ok" && "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
                      currentOutputBadge.tone === "warn" && "bg-amber-500/15 text-amber-700 dark:text-amber-300",
                      currentOutputBadge.tone === "neutral" && "bg-muted text-muted-foreground"
                    )}
                  >
                    {currentOutputBadge.tone === "ok" && <CheckCircle2 className="h-3 w-3" />}
                    {currentOutputBadge.tone === "warn" && <AlertTriangle className="h-3 w-3" />}
                    {currentOutputBadge.text}
                  </span>
                )}
              </div>

              {/* Single-Image Viewport */}
              <div className="p-3.5">
                <div
                  className="relative flex min-h-[17rem] max-h-[52vh] w-full items-center justify-center overflow-hidden rounded-xl border border-border/75"
                  style={{
                    backgroundImage:
                      "linear-gradient(45deg, color-mix(in oklch, var(--muted) 65%, transparent) 25%, transparent 25%), linear-gradient(-45deg, color-mix(in oklch, var(--muted) 65%, transparent) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, color-mix(in oklch, var(--muted) 65%, transparent) 75%), linear-gradient(-45deg, transparent 75%, color-mix(in oklch, var(--muted) 65%, transparent) 75%)",
                    backgroundSize: "16px 16px",
                    backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0",
                  }}
                >
                  {mediaLoadState.url === mediaUrl && mediaLoadState.status === "loading" && (
                    <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-background/35 backdrop-blur-[1px]">
                      <Loader2 className="h-5 w-5 animate-spin text-primary" />
                    </div>
                  )}

                  {mediaLoadState.url === mediaUrl && mediaLoadState.status === "error" ? (
                    <div className="flex flex-col items-center gap-2.5 p-6 text-center text-xs">
                      <ImageOff className="h-8 w-8 text-destructive/80" />
                      <p className="font-medium text-destructive">
                        {t("预览图加载失败，可能转码产物缺失或损坏", "Failed to load image — output may be missing or corrupt")}
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        {variant !== "original" && (
                          <Button size="sm" variant="outline" onClick={() => setVariant("original")}>
                            {t("切换查看原图", "View Original")}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="destructive"
                          disabled={activeJob.status === "running" || retryingIds.has(activeJob.id)}
                          onClick={() => retrySingleMutation.mutate(activeJob.id)}
                        >
                          <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                          {t("立即重试转码", "Retry Transcode")}
                        </Button>
                      </div>
                    </div>
                  ) : renderAsVideo ? (
                    <video
                      key={mediaUrl}
                      src={mediaUrl}
                      controls
                      loop
                      muted
                      playsInline
                      onLoadedMetadata={(e) => {
                        const v = e.currentTarget;
                        setMediaLoadState({
                          url: mediaUrl,
                          status: "loaded",
                          naturalWidth: v.videoWidth || undefined,
                          naturalHeight: v.videoHeight || undefined,
                        });
                      }}
                      onError={() => setMediaLoadState({ url: mediaUrl, status: "error" })}
                      className="max-h-[50vh] max-w-full object-contain"
                    />
                  ) : (
                    <img
                      key={mediaUrl}
                      src={mediaUrl}
                      alt={getDisplayFilename(activeJob)}
                      onLoad={(e) => {
                        const img = e.currentTarget;
                        setMediaLoadState({
                          url: mediaUrl,
                          status: "loaded",
                          naturalWidth: img.naturalWidth || undefined,
                          naturalHeight: img.naturalHeight || undefined,
                        });
                      }}
                      onError={() => setMediaLoadState({ url: mediaUrl, status: "error" })}
                      className="max-h-[50vh] max-w-full object-contain"
                    />
                  )}

                  {/* Actual Rendered Resolution Pill (great for verifying transcode scaling) */}
                  {mediaLoadState.url === mediaUrl &&
                    mediaLoadState.status === "loaded" &&
                    mediaLoadState.naturalWidth &&
                    mediaLoadState.naturalHeight && (
                      <span className="pointer-events-none absolute bottom-2 right-2 rounded-md bg-background/80 px-2 py-0.5 font-mono text-[10px] text-foreground shadow-xs backdrop-blur-sm">
                        {mediaLoadState.naturalWidth} × {mediaLoadState.naturalHeight}
                      </span>
                    )}
                </div>

                {/* Full Error Message Box when Failed */}
                {activeJob.error_message && (
                  <div className="mt-3 rounded-lg border border-destructive/40 bg-destructive/10 p-2.5 text-xs">
                    <p className="mb-1 flex items-center gap-1.5 font-semibold text-destructive">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      {t("转码错误信息", "Transcode Error")}
                    </p>
                    <pre className="max-h-28 overflow-y-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed text-destructive/90">
                      {activeJob.error_message}
                    </pre>
                  </div>
                )}

                {/* Asset & Job Metadata Summary */}
                <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-lg border border-border/60 bg-muted/20 p-2.5 text-[11px]">
                  <div className="min-w-0">
                    <dt className="text-muted-foreground">{t("资产标识", "Asset Key")}</dt>
                    <dd className="truncate font-mono text-foreground" title={activeJob.asset_key}>
                      {activeJob.asset_key}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-muted-foreground">{t("原图规格", "Original Specs")}</dt>
                    <dd className="truncate font-mono text-foreground">
                      {activeJob.width && activeJob.height ? `${activeJob.width}×${activeJob.height}` : "—"}
                      {activeJob.file_size ? ` · ${formatBytes(activeJob.file_size)}` : ""}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-muted-foreground">{t("目标格式 / 尝试次数", "Target / Attempts")}</dt>
                    <dd className="font-mono uppercase text-foreground">
                      {activeJob.target_format} · #{activeJob.attempts}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-muted-foreground">{t("完成时间", "Finished At")}</dt>
                    <dd className="flex items-center gap-1 truncate text-foreground">
                      <Clock className="h-3 w-3 shrink-0 text-muted-foreground" />
                      <span>{formatDate(activeJob.finished_at || activeJob.created_at)}</span>
                    </dd>
                  </div>
                  {activeJob.preview_path && (
                    <div className="col-span-2 min-w-0 border-t border-border/50 pt-1.5">
                      <dt className="text-muted-foreground">{t("产物路径", "Output Paths")}</dt>
                      <dd className="truncate font-mono text-[10px] text-muted-foreground" title={activeJob.preview_path}>
                        preview: {activeJob.preview_path}
                        {activeJob.thumb_path ? ` · thumb: ${activeJob.thumb_path}` : ""}
                      </dd>
                    </div>
                  )}
                </dl>

                {/* Bottom Action Bar for Current Image */}
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    disabled={activeJob.status === "running" || retryingIds.has(activeJob.id)}
                    onClick={() => retrySingleMutation.mutate(activeJob.id)}
                    className={cn(
                      "inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs transition-all disabled:pointer-events-none",
                      retryButtonStyle(activeJob.status)
                    )}
                  >
                    {activeJob.status === "running" || retryingIds.has(activeJob.id) ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RotateCcw className="h-3.5 w-3.5" />
                    )}
                    {t("重试当前文件", "Retry Current File")}
                  </button>

                  <div className="flex items-center gap-1.5">
                    <a
                      href={mediaUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-border/70 bg-background/70 px-2.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      {t("原尺寸", "Open File")}
                    </a>
                    <Link
                      to="/asset/$key"
                      params={{ key: activeJob.asset_key }}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-border/70 bg-background/70 px-2.5 text-xs font-medium text-primary transition-colors hover:bg-primary/10"
                    >
                      {t("资产详情", "Asset Detail")}
                    </Link>
                  </div>
                </div>
              </div>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
