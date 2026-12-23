import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FolderInput,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  XCircle,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  SelectMenu,
  Textarea,
  useToast,
} from "@nayaccr/ui";
import { useI18n } from "@/components/providers/locale-provider";
import { api } from "@/lib/api";
import type { ImportJob } from "@/lib/types";

export function ImportJobsPanel() {
  const { t } = useI18n();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [sourceType, setSourceType] = useState<ImportJob["source_type"]>("local_dir");
  const [localPath, setLocalPath] = useState("");
  const [allowedRoots, setAllowedRoots] = useState("");
  const [urlsText, setUrlsText] = useState("");
  const [srcStrategy, setSrcStrategy] = useState("");
  const [srcPrefix, setSrcPrefix] = useState("");
  const [artistName, setArtistName] = useState("");
  const [dupPolicy, setDupPolicy] = useState("skip");
  const [targetStrategy, setTargetStrategy] = useState("local");

  const strategiesQuery = useQuery({
    queryKey: ["storage", "strategies"],
    queryFn: () => api.listStorageStrategies(),
  });
  const jobsQuery = useQuery({
    queryKey: ["import", "jobs"],
    queryFn: () => api.listImportJobs(30),
    refetchInterval: (q) =>
      q.state.data?.some((j) => j.status === "running" || j.status === "pending") ? 2000 : false,
  });

  const createMutation = useMutation({
    mutationFn: () =>
      api.createImportJob(sourceType, {
        local_path: sourceType === "local_dir" ? localPath.trim() : undefined,
        allowed_roots:
          sourceType === "local_dir" && allowedRoots.trim()
            ? allowedRoots
                .split(/\r?\n/)
                .map((s) => s.trim())
                .filter(Boolean)
            : undefined,
        urls:
          sourceType === "url_list"
            ? urlsText
                .split(/\r?\n/)
                .map((s) => s.trim())
                .filter(Boolean)
            : undefined,
        source_strategy: sourceType === "storage_strategy" ? srcStrategy : undefined,
        source_prefix: sourceType === "storage_strategy" ? srcPrefix.trim() : undefined,
        artist_name: artistName.trim() || undefined,
        duplicate_policy: dupPolicy,
        storage_strategy: targetStrategy,
      }),
    onSuccess: () => {
      setLocalPath("");
      setUrlsText("");
      void qc.invalidateQueries({ queryKey: ["import", "jobs"] });
      toast({ variant: "success", title: t("批量迁移任务已创建并启动", "Import job started") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const pauseMutation = useMutation({
    mutationFn: (id: string) => api.pauseImportJob(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["import", "jobs"] }),
  });
  const resumeMutation = useMutation({
    mutationFn: (id: string) => api.resumeImportJob(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["import", "jobs"] }),
  });
  const retryMutation = useMutation({
    mutationFn: (id: string) => api.retryFailedImportJob(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["import", "jobs"] });
      toast({ variant: "success", title: t("已为失败条目创建重试任务", "Retry job started") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });
  const cancelMutation = useMutation({
    mutationFn: (id: string) => api.cancelImportJob(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["import", "jobs"] }),
  });

  const strategies = strategiesQuery.data || [];

  return (
    <div className="space-y-4">
      <Card className="border-border/80 bg-card/85">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <FolderInput className="h-4 w-4 text-primary" />
            {t("批量迁移与导入向导 (Import Jobs)", "Batch Migration & Import Wizard")}
          </CardTitle>
          <CardDescription>
            {t(
              "支持从本地/NAS 目录、公开 URL 列表或已配置的 S3/WebDAV 存储桶断点续传导入，支持随时暂停、恢复与失败重试。",
              "Resumable background migration from local/NAS folders, URL lists, or S3/WebDAV strategies."
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="min-w-0 space-y-1">
              <label className="text-xs text-muted-foreground">{t("导入来源类型", "Source Type")}</label>
              <SelectMenu
                ariaLabel={t("导入来源类型", "Source type")}
                fullWidth
                value={sourceType}
                onValueChange={(v) => setSourceType(v as ImportJob["source_type"])}
                options={[
                  { value: "local_dir", label: t("本地目录 / NAS 挂载", "Local / NAS Directory") },
                  { value: "url_list", label: t("公开 URL 列表", "HTTP(S) URL List") },
                  { value: "storage_strategy", label: t("已有存储策略 (S3/WebDAV)", "Storage Strategy (S3/WebDAV)") },
                ]}
              />
            </div>
            <div className="min-w-0 space-y-1">
              <label className="text-xs text-muted-foreground">{t("目标存储策略", "Target Storage")}</label>
              <SelectMenu
                ariaLabel={t("目标存储策略", "Target storage")}
                fullWidth
                value={targetStrategy}
                onValueChange={setTargetStrategy}
                options={
                  strategies.length > 0
                    ? strategies.map((s) => ({ value: s.name, label: `${s.name} (${s.type})` }))
                    : [{ value: "local", label: "local" }]
                }
              />
            </div>
            <div className="min-w-0 space-y-1">
              <label className="text-xs text-muted-foreground">{t("去重策略", "Duplicate Policy")}</label>
              <SelectMenu
                ariaLabel={t("去重策略", "Duplicate policy")}
                fullWidth
                value={dupPolicy}
                onValueChange={setDupPolicy}
                options={[
                  { value: "skip", label: t("跳过已存在", "Skip existing") },
                  { value: "overwrite", label: t("覆盖元数据", "Overwrite metadata") },
                  { value: "keep_both", label: t("保留两份", "Keep both") },
                ]}
              />
            </div>
          </div>

          {sourceType === "local_dir" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                value={localPath}
                onChange={(e) => setLocalPath(e.target.value)}
                placeholder={t("本地或 NAS 文件夹绝对路径（如 /mnt/nas/artworks）", "Directory path")}
              />
              <Input
                value={allowedRoots}
                onChange={(e) => setAllowedRoots(e.target.value)}
                placeholder={t("允许根目录白名单（可选，用于安全边界）", "Allowed root (optional)")}
              />
            </div>
          )}

          {sourceType === "url_list" && (
            <Textarea
              rows={4}
              value={urlsText}
              onChange={(e) => setUrlsText(e.target.value)}
              placeholder={t("每行一个公开图片/视频 http(s) URL（内置 SSRF 防护）", "One public http(s) media URL per line")}
            />
          )}

          {sourceType === "storage_strategy" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <SelectMenu
                ariaLabel={t("来源存储策略", "Source strategy")}
                fullWidth
                value={srcStrategy}
                onValueChange={setSrcStrategy}
                options={[
                  { value: "", label: t("选择来源策略…", "Select source strategy...") },
                  ...strategies.map((s) => ({ value: s.name, label: `${s.name} (${s.type})` })),
                ]}
              />
              <Input
                value={srcPrefix}
                onChange={(e) => setSrcPrefix(e.target.value)}
                placeholder={t("对象前缀过滤（可选，如 uploads/2025）", "Prefix (optional)")}
              />
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <Input
              value={artistName}
              onChange={(e) => setArtistName(e.target.value)}
              placeholder={t("默认画师名（可选）", "Default artist (optional)")}
              className="w-60"
            />
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => void jobsQuery.refetch()}>
                <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                {t("刷新任务", "Refresh")}
              </Button>
              <Button size="sm" onClick={() => createMutation.mutate()} disabled={createMutation.isPending}>
                <Play className="mr-1.5 h-3.5 w-3.5" />
                {t("启动迁移任务", "Start Import Job")}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className="border-border/80 bg-card/85">
        <CardContent className="divide-y divide-border/60 p-0">
          {(jobsQuery.data || []).length === 0 ? (
            <p className="p-6 text-center text-xs text-muted-foreground">{t("暂无迁移任务记录", "No import jobs yet")}</p>
          ) : (
            (jobsQuery.data || []).map((job) => {
              const pct = job.total_items > 0 ? Math.round((job.processed_items / job.total_items) * 100) : 0;
              return (
                <div key={job.id} className="space-y-2 px-4 py-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline">{job.source_type}</Badge>
                      <Badge
                        variant={
                          job.status === "completed"
                            ? "success"
                            : job.status === "failed" || job.status === "cancelled"
                              ? "destructive"
                              : job.status === "paused"
                                ? "warning"
                                : "primary"
                        }
                      >
                        {job.status}
                      </Badge>
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {job.config.local_path || job.config.source_strategy || `${job.config.urls?.length || 0} URLs`}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(job.status === "running" || job.status === "pending") && (
                        <Button size="sm" variant="outline" className="h-7 px-2" onClick={() => pauseMutation.mutate(job.id)}>
                          <Pause className="mr-1 h-3 w-3" />
                          {t("暂停", "Pause")}
                        </Button>
                      )}
                      {(job.status === "paused" || job.status === "failed") && (
                        <Button size="sm" variant="outline" className="h-7 px-2" onClick={() => resumeMutation.mutate(job.id)}>
                          <Play className="mr-1 h-3 w-3" />
                          {t("继续", "Resume")}
                        </Button>
                      )}
                      {job.failed_list.length > 0 && job.status !== "running" && (
                        <Button size="sm" variant="outline" className="h-7 px-2" onClick={() => retryMutation.mutate(job.id)}>
                          <RotateCcw className="mr-1 h-3 w-3" />
                          {t(`重试失败 (${job.failed_list.length})`, `Retry Failed (${job.failed_list.length})`)}
                        </Button>
                      )}
                      {job.status !== "completed" && job.status !== "cancelled" && (
                        <Button size="sm" variant="ghost" className="h-7 px-2 text-destructive" onClick={() => cancelMutation.mutate(job.id)}>
                          <XCircle className="mr-1 h-3 w-3" />
                          {t("取消", "Cancel")}
                        </Button>
                      )}
                    </div>
                  </div>

                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                    <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${pct}%` }} />
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
                    <span className="ng-num">
                      {t("进度", "Progress")}: {job.processed_items}/{job.total_items} ({pct}%)
                    </span>
                    <span className="ng-num text-emerald-600 dark:text-emerald-400">
                      {t("导入", "Imported")}: {job.imported_items}
                    </span>
                    <span className="ng-num">
                      {t("跳过", "Skipped")}: {job.skipped_items}
                    </span>
                    <span className="ng-num text-destructive">
                      {t("失败", "Failed")}: {job.failed_items}
                    </span>
                    {job.error_message && <span className="text-destructive">{job.error_message}</span>}
                  </div>
                </div>
              );
            })
          )}
        </CardContent>
      </Card>
    </div>
  );
}
