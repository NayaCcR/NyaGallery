import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Database,
  FolderHeart,
  Images,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Shield,
  ShieldCheck,
  Tags,
  Trash2,
  Users,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  Input,
  SelectMenu,
  StatCard,
  Switch,
  useToast,
} from "@nayaccr/ui";
import { AccountsPanel } from "@/components/admin/accounts-panel";
import { LogsPanel, SecurityPanel } from "@/components/admin/audit-security-panel";
import { ImportJobsPanel } from "@/components/admin/import-jobs-panel";
import { PluginsPanel } from "@/components/admin/plugins-panel";
import { TranscodePanel } from "@/components/admin/transcode-panel";
import { useIsEmbeddedPane } from "@/components/layout/embedded-pane-context";
import { PageHeading } from "@/components/layout/page";
import { useNyaShell } from "@/components/layout/shell/app-shell";
import { useI18n } from "@/components/providers/locale-provider";
import { useAdminSections, type AdminSectionId, type AdminSectionMeta } from "@/lib/admin-sections";
import { api } from "@/lib/api";
import type { RebuildReport, StorageStrategyConfig, VerifyReport } from "@/lib/types";
import { cn } from "@/lib/utils";

const CARD = "border-border/80 bg-card/85";

export function AdminPage({ section }: { section: AdminSectionId }) {
  const { t } = useI18n();
  const sections = useAdminSections();
  const shell = useNyaShell();
  const embedded = useIsEmbeddedPane();
  const meta = sections.find((s) => s.id === section) ?? sections[0];
  // The sidebar layout already shows these sub-pages nested in the navigation; other layouts get an in-page rail.
  const showRail = embedded || !shell || shell.layout !== "sidebar";

  let content: ReactNode;
  switch (section) {
    case "storage":
      content = <StorageSection />;
      break;
    case "transcode":
      content = <TranscodePanel />;
      break;
    case "watch":
      content = <WatchSection />;
      break;
    case "import":
      content = <ImportJobsPanel />;
      break;
    case "trash":
      content = <TrashSection />;
      break;
    case "plugins":
      content = <PluginsPanel />;
      break;
    case "accounts":
      content = <AccountsPanel />;
      break;
    case "security":
      content = <SecurityPanel />;
      break;
    case "logs":
      content = <LogsPanel />;
      break;
    default:
      content = <OverviewSection sections={sections} />;
  }

  const headingInHeader = Boolean(!embedded && shell?.hasHeaderToolbar);

  const isWideSplit = section === "transcode";
  const maxWidthClass = isWideSplit
    ? showRail
      ? "max-w-[88rem]"
      : "max-w-7xl"
    : showRail
      ? "max-w-6xl"
      : "max-w-5xl";

  return (
    <div className={cn("mx-auto w-full px-4 pb-10 sm:px-6", headingInHeader ? "pt-2 sm:pt-3" : "pt-6", maxWidthClass)}>
      <div className={cn(showRail && "lg:grid lg:grid-cols-[14rem_minmax(0,1fr)] lg:items-start lg:gap-6")}>
        {showRail && <AdminSectionRail sections={sections} current={section} />}
        <div className="min-w-0 space-y-5">
          <AdminMobileSwitcher sections={sections} current={meta} />
          {!headingInHeader && (
            <p className="-mb-3.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
              <Shield className="h-3 w-3 text-primary" />
              {t("管理后台", "Admin")}
              <span className="text-border">/</span>
              <span className="text-foreground/80">{meta.group}</span>
            </p>
          )}
          <PageHeading icon={meta.icon} title={meta.label} description={meta.description} />
          <div key={section} className="ng-section-enter space-y-4">
            {content}
          </div>
        </div>
      </div>
    </div>
  );
}

function groupSections(sections: AdminSectionMeta[]) {
  const out: Array<{ label: string; items: AdminSectionMeta[] }> = [];
  for (const s of sections) {
    const last = out[out.length - 1];
    if (last && last.label === s.group) last.items.push(s);
    else out.push({ label: s.group, items: [s] });
  }
  return out;
}

function AdminSectionRail({ sections, current }: { sections: AdminSectionMeta[]; current: AdminSectionId }) {
  const { t } = useI18n();
  return (
    <aside className="sticky top-20 hidden lg:block">
      <nav aria-label={t("管理后台分区", "Admin sections")} className="ng-surface space-y-3 p-2.5">
        {groupSections(sections).map((group) => (
          <div key={group.label} className="space-y-0.5">
            <p className="px-2.5 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/80">
              {group.label}
            </p>
            {group.items.map((s) => {
              const active = s.id === current;
              return (
                <Link
                  key={s.id}
                  to={s.href as "/"}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "group flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium transition-colors",
                    active ? "bg-primary/12 text-primary" : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                  )}
                >
                  <span
                    className={cn(
                      "grid h-6 w-6 shrink-0 place-items-center rounded-md transition-colors [&>svg]:h-3.5 [&>svg]:w-3.5",
                      active ? "bg-primary text-primary-foreground" : "bg-muted/60 group-hover:text-foreground"
                    )}
                  >
                    {s.icon}
                  </span>
                  <span className="truncate">{s.label}</span>
                </Link>
              );
            })}
          </div>
        ))}
      </nav>
    </aside>
  );
}

/** Below `lg` the sidebar is hidden, so a compact grouped picker replaces tabs on phones. */
function AdminMobileSwitcher({ sections, current }: { sections: AdminSectionMeta[]; current: AdminSectionMeta }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <div className="lg:hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="ng-surface flex w-full items-center gap-3 px-3.5 py-2.5 text-left"
      >
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground">
          {current.icon}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[11px] text-muted-foreground">{t("切换管理分区", "Switch section")}</span>
          <span className="block truncate text-sm font-semibold">{current.label}</span>
        </span>
        <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform duration-200", open && "rotate-180")} />
      </button>
      {open && (
        <div className="ng-surface animate-fade-up mt-2 space-y-2 p-2">
          {groupSections(sections).map((group) => (
            <div key={group.label}>
              <p className="px-2.5 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground/80">
                {group.label}
              </p>
              <div className="grid grid-cols-2 gap-1">
                {group.items.map((s) => (
                  <Link
                    key={s.id}
                    to={s.href as "/"}
                    onClick={() => setOpen(false)}
                    className={cn(
                      "flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] font-medium transition-colors [&_svg]:h-3.5 [&_svg]:w-3.5",
                      s.id === current.id ? "bg-primary/12 text-primary" : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                    )}
                  >
                    {s.icon}
                    <span className="truncate">{s.label}</span>
                  </Link>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// -----------------------------------------------------------------------------
// Overview
// -----------------------------------------------------------------------------
function OverviewSection({ sections }: { sections: AdminSectionMeta[] }) {
  const { t } = useI18n();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [rebuildReport, setRebuildReport] = useState<RebuildReport | null>(null);
  const [verifyReport, setVerifyReport] = useState<VerifyReport | null>(null);
  const statsQuery = useQuery({ queryKey: ["admin", "stats"], queryFn: () => api.stats() });
  const stats = statsQuery.data;

  const rebuildMutation = useMutation({
    mutationFn: () => api.rebuildDB(),
    onSuccess: (res) => {
      setRebuildReport(res);
      void qc.invalidateQueries({ queryKey: ["admin", "stats"] });
      void qc.invalidateQueries({ queryKey: ["assets"] });
      toast({ variant: "success", title: t("索引重建完成", "Rebuild completed"), description: `${res.assets_indexed} assets · ${res.duration_ms} ms` });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const verifyMutation = useMutation({
    mutationFn: () => api.verifyArchive(true),
    onSuccess: (res) => {
      setVerifyReport(res);
      toast({ variant: res.issues.length === 0 ? "success" : "warning", title: t("完整性校验完成", "Verify done"), description: `${res.ok}/${res.checked} OK` });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label={t("归档作品数", "Total Assets")} value={String(stats?.total_assets ?? 0)} icon={<Images className="h-4 w-4" />} />
        <StatCard label={t("标签词条数", "Catalog Tags")} value={String(stats?.total_tags ?? 0)} icon={<Tags className="h-4 w-4" />} />
        <StatCard label={t("聚合实体数", "Entities")} value={String(stats?.total_entities ?? 0)} icon={<Users className="h-4 w-4" />} />
        <StatCard label={t("虚拟目录数", "Virtual Folders")} value={String(stats?.total_folders ?? 0)} icon={<FolderHeart className="h-4 w-4" />} />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card className={CARD}>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Database className="h-4 w-4 text-primary" />
              {t("重建数据库索引", "Rebuild Database Index")}
            </CardTitle>
            <CardDescription>
              {t("并发扫描 storage/metadata/*.json 与 storage/posts/*.json 重建索引。", "Concurrently scan metadata buckets to rebuild SQL index.")}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Button size="sm" onClick={() => rebuildMutation.mutate()} disabled={rebuildMutation.isPending}>
              {rebuildMutation.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-1.5 h-4 w-4" />}
              {t("立即重建索引", "Run rebuild-db")}
            </Button>
            {rebuildReport && (
              <p className="rounded-lg bg-muted/40 p-3 text-xs">
                {t(
                  `已索引 ${rebuildReport.assets_indexed} 作品、${rebuildReport.posts_indexed} 帖子（${rebuildReport.duration_ms} ms）`,
                  `Indexed ${rebuildReport.assets_indexed} assets & ${rebuildReport.posts_indexed} posts (${rebuildReport.duration_ms} ms)`
                )}
              </p>
            )}
          </CardContent>
        </Card>

        <Card className={CARD}>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldCheck className="h-4 w-4 text-primary" />
              {t("归档完整性校验", "Verify Archive")}
            </CardTitle>
            <CardDescription>{t("校验本地原图文件存在性与完整 SHA-256 指纹。", "Verify original files and full SHA-256 digests.")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Button size="sm" variant="outline" onClick={() => verifyMutation.mutate()} disabled={verifyMutation.isPending}>
              {verifyMutation.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <CheckCircle2 className="mr-1.5 h-4 w-4" />}
              {t("执行全量校验", "Run Verify")}
            </Button>
            {verifyReport && (
              <p className="rounded-lg bg-muted/40 p-3 text-xs">
                {t(
                  `已校验 ${verifyReport.checked} 项，正常 ${verifyReport.ok}，异常 ${verifyReport.issues.length}`,
                  `Checked ${verifyReport.checked}, OK ${verifyReport.ok}, Issues ${verifyReport.issues.length}`
                )}
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="space-y-4 pt-1">
        {groupSections(sections.filter((s) => s.id !== "overview")).map((group) => (
          <section key={group.label} className="space-y-2">
            <h2 className="px-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">{group.label}</h2>
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {group.items.map((s) => (
                <Link
                  key={s.id}
                  to={s.href as "/"}
                  className="ng-surface ng-surface-hover group flex items-start gap-3 p-3.5"
                >
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary transition-colors group-hover:bg-primary group-hover:text-primary-foreground">
                    {s.icon}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1 text-sm font-semibold">
                      {s.label}
                      <ArrowRight className="h-3.5 w-3.5 -translate-x-1 opacity-0 transition-all group-hover:translate-x-0 group-hover:opacity-100" />
                    </span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{s.description}</span>
                  </span>
                </Link>
              ))}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}

// -----------------------------------------------------------------------------
// Storage strategies
// -----------------------------------------------------------------------------
function StorageSection() {
  const { t } = useI18n();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [sName, setSName] = useState("");
  const [sType, setSType] = useState<StorageStrategyConfig["type"]>("s3");
  const [sEndpoint, setSEndpoint] = useState("");
  const [sBucket, setSBucket] = useState("");
  const [sRegion, setSRegion] = useState("auto");
  const [sPrefix, setSPrefix] = useState("original");
  const [sKeyId, setSKeyId] = useState("");
  const [sKeySecret, setSKeySecret] = useState("");
  const [sUser, setSUser] = useState("");
  const [sPass, setSPass] = useState("");
  const [sToken, setSToken] = useState("");
  const [sDefault, setSDefault] = useState(false);
  const strategiesQuery = useQuery({ queryKey: ["storage", "strategies"], queryFn: () => api.listStorageStrategies() });

  const buildStrategyPayload = (): StorageStrategyConfig => ({
    name: sName.trim(),
    type: sType,
    endpoint: sEndpoint.trim() || undefined,
    bucket: sBucket.trim() || undefined,
    region: sRegion.trim() || undefined,
    prefix: sPrefix.trim() || undefined,
    access_key_id: sKeyId.trim() || undefined,
    access_key_secret: sKeySecret || undefined,
    username: sUser.trim() || undefined,
    password: sPass || undefined,
    token: sToken.trim() || undefined,
    is_default: sDefault,
    enabled: true,
  });

  const saveStrategyMutation = useMutation({
    mutationFn: () => api.upsertStorageStrategy(buildStrategyPayload()),
    onSuccess: () => {
      setSName("");
      setSKeySecret("");
      setSPass("");
      setSToken("");
      void qc.invalidateQueries({ queryKey: ["storage", "strategies"] });
      toast({ variant: "success", title: t("存储策略已加密保存", "Storage strategy saved") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });
  const testStrategyMutation = useMutation({
    mutationFn: () => api.testStorageStrategy(buildStrategyPayload()),
    onSuccess: () => toast({ variant: "success", title: t("存储后端读写探测成功", "Storage probe OK") }),
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });
  const deleteStrategyMutation = useMutation({
    mutationFn: (name: string) => api.deleteStorageStrategy(name),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["storage", "strategies"] });
      toast({ variant: "success", title: t("已删除存储策略", "Strategy deleted") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  return (
    <>
      <Card className={CARD}>
        <CardHeader>
          <CardTitle className="text-base">{t("新增 / 更新云存储策略", "Configure Storage Strategy")}</CardTitle>
          <CardDescription>
            {t(
              "所有密钥均经主核 AES-256-GCM 认证加密入库，远端原图回源自动缓存至 storage/remote-cache/。",
              "Credentials are encrypted with AES-256-GCM; remote reads cache locally in storage/remote-cache/."
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <Input value={sName} onChange={(e) => setSName(e.target.value)} placeholder={t("策略名称（如 r2_main）", "Strategy Name")} />
            <SelectMenu
              ariaLabel={t("存储后端类型", "Backend type")}
              fullWidth
              value={sType}
              onValueChange={(v) => setSType(v as StorageStrategyConfig["type"])}
              options={[
                { value: "s3", label: "S3 / R2 / MinIO / B2" },
                { value: "webdav", label: "WebDAV" },
                { value: "oss", label: t("阿里云 OSS", "Alibaba OSS") },
                { value: "upyun", label: t("又拍云 Upyun", "Upyun") },
                { value: "onedrive", label: "OneDrive (Graph API)" },
                { value: "local", label: t("本地目录 Local", "Local") },
              ]}
            />
            <Input value={sPrefix} onChange={(e) => setSPrefix(e.target.value)} placeholder={t("对象前缀（如 original）", "Prefix")} />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Input value={sEndpoint} onChange={(e) => setSEndpoint(e.target.value)} placeholder="Endpoint URL (https://...)" />
            {(sType === "s3" || sType === "oss" || sType === "upyun") && (
              <Input value={sBucket} onChange={(e) => setSBucket(e.target.value)} placeholder="Bucket" />
            )}
            {sType === "s3" && <Input value={sRegion} onChange={(e) => setSRegion(e.target.value)} placeholder="Region (auto / us-east-1)" />}
          </div>
          {(sType === "s3" || sType === "oss") && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Input value={sKeyId} onChange={(e) => setSKeyId(e.target.value)} placeholder="Access Key ID" />
              <Input type="password" value={sKeySecret} onChange={(e) => setSKeySecret(e.target.value)} placeholder="Access Key Secret" />
            </div>
          )}
          {(sType === "webdav" || sType === "upyun") && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Input value={sUser} onChange={(e) => setSUser(e.target.value)} placeholder={sType === "upyun" ? "Operator" : "Username"} />
              <Input type="password" value={sPass} onChange={(e) => setSPass(e.target.value)} placeholder="Password" />
            </div>
          )}
          {(sType === "onedrive" || sType === "webdav") && (
            <Input type="password" value={sToken} onChange={(e) => setSToken(e.target.value)} placeholder="Bearer Access Token (optional for WebDAV)" />
          )}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-2">
              <Switch checked={sDefault} onCheckedChange={setSDefault} />
              <span className="text-xs text-muted-foreground">{t("设为默认上传存储策略", "Set as default upload strategy")}</span>
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => testStrategyMutation.mutate()} disabled={!sName.trim() || testStrategyMutation.isPending}>
                {t("测试读写", "Test Probe")}
              </Button>
              <Button size="sm" onClick={() => saveStrategyMutation.mutate()} disabled={!sName.trim() || saveStrategyMutation.isPending}>
                <Plus className="mr-1.5 h-3.5 w-3.5" />
                {t("保存策略", "Save Strategy")}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className={CARD}>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">{t("已配置的存储策略", "Configured Strategies")}</CardTitle>
        </CardHeader>
        <CardContent className="divide-y divide-border/60 p-0">
          {(strategiesQuery.data || []).map((st) => (
            <div key={st.name} className="flex items-center justify-between px-4 py-3 text-xs">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <span className="font-mono font-semibold">{st.name}</span>
                  <Badge variant="primary">{st.type}</Badge>
                  {st.is_default && <Badge variant="success">{t("默认", "Default")}</Badge>}
                </div>
                <p className="text-muted-foreground">{st.endpoint || st.root_path || "storage/"}</p>
              </div>
              {st.name !== "local" && (
                <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => deleteStrategyMutation.mutate(st.name)}>
                  <Trash2 className="h-3.5 w-3.5 text-destructive" />
                </Button>
              )}
            </div>
          ))}
        </CardContent>
      </Card>
    </>
  );
}

// -----------------------------------------------------------------------------
// Watch folders
// -----------------------------------------------------------------------------
function WatchSection() {
  const { t } = useI18n();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [wPath, setWPath] = useState("");
  const [wArtist, setWArtist] = useState("");
  const [wConflict, setWConflict] = useState<"skip" | "replace">("skip");
  const watchQuery = useQuery({ queryKey: ["watch", "dirs"], queryFn: () => api.listWatchDirs() });

  const saveWatchMutation = useMutation({
    mutationFn: () => api.upsertWatchDir({ path: wPath.trim(), default_artist: wArtist.trim(), conflict_policy: wConflict, enabled: true }),
    onSuccess: () => {
      setWPath("");
      setWArtist("");
      void qc.invalidateQueries({ queryKey: ["watch", "dirs"] });
      toast({ variant: "success", title: t("监听目录已添加", "Watch directory saved") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });
  const scanWatchMutation = useMutation({
    mutationFn: (id: string) => api.scanWatchDir(id),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ["watch", "dirs"] });
      void qc.invalidateQueries({ queryKey: ["assets"] });
      toast({
        variant: "success",
        title: t("目录扫描完成", "Scan completed"),
        description: t(`扫描 ${res.scanned}，新导入 ${res.imported}，跳过 ${res.skipped}`, `Scanned ${res.scanned}, imported ${res.imported}`),
      });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });
  const deleteWatchMutation = useMutation({
    mutationFn: (id: string) => api.deleteWatchDir(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["watch", "dirs"] }),
  });

  return (
    <>
      <Card className={cn(CARD, "p-4")}>
        <div className="grid gap-2 sm:grid-cols-4">
          <Input value={wPath} onChange={(e) => setWPath(e.target.value)} placeholder={t("本地目录路径（如 ./inbox）", "Directory path")} />
          <Input value={wArtist} onChange={(e) => setWArtist(e.target.value)} placeholder={t("默认画师名（可选）", "Default artist")} />
          <SelectMenu
            ariaLabel={t("冲突策略", "Conflict policy")}
            fullWidth
            value={wConflict}
            onValueChange={(v) => setWConflict(v as "skip" | "replace")}
            options={[
              { value: "skip", label: t("冲突时跳过", "Skip duplicates") },
              { value: "replace", label: t("冲突时覆盖更新", "Replace metadata") },
            ]}
          />
          <Button size="sm" onClick={() => saveWatchMutation.mutate()} disabled={!wPath.trim() || saveWatchMutation.isPending}>
            <Plus className="mr-1.5 h-3.5 w-3.5" />
            {t("添加监听目录", "Add Watch Dir")}
          </Button>
        </div>
      </Card>

      <Card className={CARD}>
        <CardContent className="divide-y divide-border/60 p-0">
          {(watchQuery.data || []).length === 0 ? (
            <p className="p-6 text-center text-xs text-muted-foreground">{t("尚未配置监听目录", "No watch directories configured")}</p>
          ) : (
            (watchQuery.data || []).map((d) => (
              <div key={d.id} className="flex items-center justify-between gap-3 px-4 py-3 text-xs">
                <div className="min-w-0 space-y-0.5">
                  <p className="truncate font-mono font-medium">{d.path}</p>
                  <p className="text-muted-foreground">
                    {t(`已导入 ${d.imported_count} 项 · 策略 ${d.conflict_policy}`, `Imported ${d.imported_count} · ${d.conflict_policy}`)}
                    {d.last_error ? ` · ${d.last_error}` : ""}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button variant="outline" size="sm" className="h-7 px-2" onClick={() => scanWatchMutation.mutate(d.id)} disabled={scanWatchMutation.isPending}>
                    <Play className="mr-1 h-3 w-3" />
                    {t("扫描", "Scan")}
                  </Button>
                  <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => deleteWatchMutation.mutate(d.id)}>
                    <Trash2 className="h-3.5 w-3.5 text-destructive" />
                  </Button>
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </>
  );
}

// -----------------------------------------------------------------------------
// Trash
// -----------------------------------------------------------------------------
function TrashSection() {
  const { t } = useI18n();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [purgeTarget, setPurgeTarget] = useState<string | null>(null);
  const trashQuery = useQuery({ queryKey: ["assets", "trash"], queryFn: () => api.listAssets({ only_deleted: true, limit: 60 }) });

  const restoreMutation = useMutation({
    mutationFn: (key: string) => api.restoreAsset(key),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["assets", "trash"] });
      void qc.invalidateQueries({ queryKey: ["assets", "list"] });
      toast({ variant: "success", title: t("作品已恢复", "Asset restored") });
    },
  });
  const purgeMutation = useMutation({
    mutationFn: (key: string) => api.purgeAsset(key),
    onSuccess: () => {
      setPurgeTarget(null);
      void qc.invalidateQueries({ queryKey: ["assets", "trash"] });
      void qc.invalidateQueries({ queryKey: ["assets", "list"] });
      void qc.invalidateQueries({ queryKey: ["admin", "stats"] });
      toast({ variant: "success", title: t("作品已彻底删除", "Asset permanently deleted") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  return (
    <>
      <Card className={CARD}>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-base">
            {t("已删除的作品", "Deleted assets")}
            <Badge>{trashQuery.data?.total ?? 0}</Badge>
          </CardTitle>
        </CardHeader>
        <CardContent className="divide-y divide-border/60 p-0">
          {(trashQuery.data?.items || []).length === 0 ? (
            <p className="p-6 text-center text-xs text-muted-foreground">{t("回收站为空", "Trash is empty")}</p>
          ) : (
            (trashQuery.data?.items || []).map((asset) => (
              <div key={asset.asset_key} className="flex items-center justify-between gap-3 px-4 py-3 text-xs">
                <div className="flex min-w-0 items-center gap-3">
                  <img src={asset.thumb_api_url} alt={asset.title} className="h-10 w-10 rounded object-cover" />
                  <div className="min-w-0">
                    <p className="truncate font-medium">{asset.title || asset.original_filename}</p>
                    <p className="font-mono text-[11px] text-muted-foreground">{asset.asset_key}</p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Button variant="outline" size="sm" onClick={() => restoreMutation.mutate(asset.asset_key)} disabled={restoreMutation.isPending}>
                    <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                    {t("恢复", "Restore")}
                  </Button>
                  <Button variant="destructive" size="sm" onClick={() => setPurgeTarget(asset.asset_key)} disabled={purgeMutation.isPending}>
                    <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                    {t("彻底删除", "Purge")}
                  </Button>
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={Boolean(purgeTarget)}
        onOpenChange={(open) => {
          if (!open) setPurgeTarget(null);
        }}
        variant="destructive"
        title={t("彻底删除此作品？", "Permanently delete asset?")}
        description={t(
          "将永久移除数据库记录、元数据分桶条目以及对应的原图与缩略图文件，此操作不可恢复。",
          "This permanently deletes the database record, metadata entry, and media files on disk. This cannot be undone."
        )}
        confirmLabel={t("彻底删除", "Permanently Delete")}
        cancelLabel={t("取消", "Cancel")}
        loading={purgeMutation.isPending}
        onConfirm={() => {
          if (purgeTarget) purgeMutation.mutate(purgeTarget);
        }}
      />
    </>
  );
}
