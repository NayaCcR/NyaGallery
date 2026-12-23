import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  Download,
  FileSearch,
  Gauge,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Trash2,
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
  StatCard,
  Switch,
  useToast,
} from "@nayaccr/ui";
import { useI18n } from "@/components/providers/locale-provider";
import { api } from "@/lib/api";
import type { SecurityPolicy } from "@/lib/types";

const PAGE_SIZE = 30;

export function LogsPanel() {
  const { t } = useI18n();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [mode, setMode] = useState<"audit" | "access">("audit");
  const [actionFilter, setActionFilter] = useState("");
  const [assetFilter, setAssetFilter] = useState("");
  const [accessType, setAccessType] = useState("all");
  const [offset, setOffset] = useState(0);
  const [retentionDays, setRetentionDays] = useState("30");

  const auditQuery = useQuery({
    queryKey: ["admin", "audit-logs", actionFilter, offset],
    enabled: mode === "audit",
    queryFn: () =>
      api.adminAuditLogs({
        action: actionFilter.trim() || undefined,
        limit: PAGE_SIZE,
        offset,
      }),
  });

  const accessQuery = useQuery({
    queryKey: ["admin", "access-logs", assetFilter, accessType, offset],
    enabled: mode === "access",
    queryFn: () =>
      api.adminAccessLogs({
        asset_key: assetFilter.trim() || undefined,
        access_type: accessType === "all" ? undefined : accessType,
        limit: PAGE_SIZE,
        offset,
      }),
  });

  const pruneMutation = useMutation({
    mutationFn: () => api.adminPruneLogs(Math.max(1, Number.parseInt(retentionDays, 10) || 30)),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ["admin", "audit-logs"] });
      void qc.invalidateQueries({ queryKey: ["admin", "access-logs"] });
      toast({
        variant: "success",
        title: t("旧日志已清理", "Logs pruned"),
        description: t(
          `删除审计日志 ${res.audit_deleted} 条，访问日志 ${res.access_deleted} 条`,
          `Removed ${res.audit_deleted} audit & ${res.access_deleted} access logs`
        ),
      });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const total = mode === "audit" ? auditQuery.data?.total ?? 0 : accessQuery.data?.total ?? 0;
  const csvHref =
    mode === "audit"
      ? api.auditLogsCsvUrl({ action: actionFilter.trim() || undefined })
      : api.accessLogsCsvUrl({
          asset_key: assetFilter.trim() || undefined,
          access_type: accessType === "all" ? undefined : accessType,
        });

  return (
    <div className="space-y-4">
      <Card className="border-border/80 bg-card/85 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant={mode === "audit" ? "default" : "outline"}
              onClick={() => {
                setMode("audit");
                setOffset(0);
              }}
            >
              <FileSearch className="mr-1.5 h-3.5 w-3.5" />
              {t("管理操作审计", "Audit Logs")}
            </Button>
            <Button
              size="sm"
              variant={mode === "access" ? "default" : "outline"}
              onClick={() => {
                setMode("access");
                setOffset(0);
              }}
            >
              <Activity className="mr-1.5 h-3.5 w-3.5" />
              {t("作品访问日志", "Asset Access Logs")}
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                if (mode === "audit") void auditQuery.refetch();
                else void accessQuery.refetch();
              }}
            >
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
              {t("刷新", "Refresh")}
            </Button>
            <a
              href={csvHref}
              download
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border/80 bg-background px-3 text-xs font-medium transition-colors hover:bg-muted"
            >
              <Download className="h-3.5 w-3.5" />
              {t("导出 CSV", "Export CSV")}
            </a>
          </div>
        </div>

        <div className="grid gap-2 sm:grid-cols-4">
          {mode === "audit" ? (
            <div className="sm:col-span-2 min-w-0">
              <Input
                value={actionFilter}
                onChange={(e) => {
                  setActionFilter(e.target.value);
                  setOffset(0);
                }}
                placeholder={t("按动作筛选（如 auth.login / security.update）", "Filter by action (e.g. auth.login)")}
              />
            </div>
          ) : (
            <>
              <div className="min-w-0">
                <Input
                  value={assetFilter}
                  onChange={(e) => {
                    setAssetFilter(e.target.value);
                    setOffset(0);
                  }}
                  placeholder={t("按作品 Key 筛选", "Filter by asset_key")}
                />
              </div>
              <div className="min-w-0">
                <SelectMenu
                  ariaLabel={t("访问类型", "Access type")}
                  fullWidth
                  value={accessType}
                  onValueChange={(v) => {
                    setAccessType(v);
                    setOffset(0);
                  }}
                  options={[
                    { value: "all", label: t("全部类型", "All types") },
                    { value: "view", label: "view" },
                    { value: "original", label: "original" },
                    { value: "preview", label: "preview" },
                    { value: "thumb", label: "thumb" },
                  ]}
                />
              </div>
            </>
          )}

          <div className="min-w-0">
            <Input
              type="number"
              min={1}
              value={retentionDays}
              onChange={(e) => setRetentionDays(e.target.value)}
              placeholder={t("保留天数", "Retention days")}
            />
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => pruneMutation.mutate()}
            disabled={pruneMutation.isPending}
          >
            <Trash2 className="mr-1.5 h-3.5 w-3.5 text-destructive" />
            {t(`清理 ${retentionDays || 30} 天前日志`, `Prune >${retentionDays || 30}d`)}
          </Button>
        </div>
      </Card>

      <Card className="border-border/80 bg-card/85">
        <CardContent className="divide-y divide-border/60 p-0">
          {mode === "audit" ? (
            (auditQuery.data?.items || []).length === 0 ? (
              <p className="p-6 text-center text-xs text-muted-foreground">
                {t("暂无审计日志", "No audit logs found")}
              </p>
            ) : (
              (auditQuery.data?.items || []).map((item) => (
                <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="primary">{item.action}</Badge>
                      <span className="font-mono font-medium">{item.username || "anonymous"}</span>
                      {item.resource_type && (
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {item.resource_type}
                          {item.resource_id ? `:${item.resource_id}` : ""}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      {item.ip || "-"} · {item.created_at ? new Date(item.created_at).toLocaleString() : ""}
                    </p>
                  </div>
                  <Badge variant={item.status_code >= 400 ? "destructive" : "success"}>
                    {item.status_code}
                  </Badge>
                </div>
              ))
            )
          ) : (accessQuery.data?.items || []).length === 0 ? (
            <p className="p-6 text-center text-xs text-muted-foreground">
              {t("暂无访问日志", "No access logs found")}
            </p>
          ) : (
            (accessQuery.data?.items || []).map((item) => (
              <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">{item.access_type}</Badge>
                    <span className="font-mono font-medium">{item.asset_key}</span>
                    <span className="text-muted-foreground">{item.username || t("访客", "guest")}</span>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    {item.ip || "-"} · {item.created_at ? new Date(item.created_at).toLocaleString() : ""}
                  </p>
                </div>
                <Badge variant={item.status_code >= 400 ? "destructive" : "success"}>
                  {item.status_code}
                </Badge>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      {total > PAGE_SIZE && (
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>
            {t(`共 ${total} 条记录`, `${total} total entries`)}
          </span>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={offset === 0}
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
            >
              {t("上一页", "Prev")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={offset + PAGE_SIZE >= total}
              onClick={() => setOffset(offset + PAGE_SIZE)}
            >
              {t("下一页", "Next")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

export function SecurityPanel() {
  const { t } = useI18n();
  const { toast } = useToast();
  const qc = useQueryClient();

  const secQuery = useQuery({
    queryKey: ["admin", "security"],
    queryFn: () => api.adminGetSecurity(),
  });

  const [rateLimitEnabled, setRateLimitEnabled] = useState(true);
  const [rpm, setRpm] = useState("300");
  const [burst, setBurst] = useState("60");
  const [authRpm, setAuthRpm] = useState("30");
  const [blockedIPs, setBlockedIPs] = useState("");
  const [blockedUAs, setBlockedUAs] = useState("");
  const [regMode, setRegMode] = useState<SecurityPolicy["registration_mode"]>("closed");
  const [allowGuest, setAllowGuest] = useState(true);
  const [commentsEnabled, setCommentsEnabled] = useState(false);
  const [appName, setAppName] = useState("NyaGallery");
  const [icpBeian, setIcpBeian] = useState("");

  useEffect(() => {
    const p = secQuery.data?.policy;
    if (!p) return;
    setRateLimitEnabled(p.rate_limit_enabled);
    setRpm(String(p.requests_per_min));
    setBurst(String(p.burst));
    setAuthRpm(String(p.auth_req_per_min));
    setBlockedIPs((p.blocked_ips || []).join("\n"));
    setBlockedUAs((p.blocked_uas || []).join("\n"));
    setRegMode(p.registration_mode);
    setAllowGuest(p.allow_guest_view);
    setCommentsEnabled(Boolean(p.comments_enabled));
    setAppName(p.app_name || "NyaGallery");
    setIcpBeian(p.icp_beian || "");
  }, [secQuery.data]);

  const saveMutation = useMutation({
    mutationFn: () =>
      api.adminUpdateSecurity({
        rate_limit_enabled: rateLimitEnabled,
        requests_per_min: Math.max(10, Number.parseInt(rpm, 10) || 300),
        burst: Math.max(5, Number.parseInt(burst, 10) || 60),
        auth_req_per_min: Math.max(5, Number.parseInt(authRpm, 10) || 30),
        blocked_ips: blockedIPs
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean),
        blocked_uas: blockedUAs
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean),
        registration_mode: regMode,
        allow_guest_view: allowGuest,
        comments_enabled: commentsEnabled,
        app_name: appName.trim() || "NyaGallery",
        icp_beian: icpBeian.trim(),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["admin", "security"] });
      void qc.invalidateQueries({ queryKey: ["site", "config"] });
      void qc.invalidateQueries({ queryKey: ["auth", "me"] });
      toast({ variant: "success", title: t("安全策略与站点配置已生效", "Security policy updated") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const metrics = secQuery.data?.metrics;

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard
          label={t("已拦截黑名单请求", "Blocked Requests")}
          value={String(metrics?.blocked_requests ?? 0)}
          icon={<ShieldAlert className="h-4 w-4" />}
        />
        <StatCard
          label={t("触发限流 (429)", "Rate-Limited (429)")}
          value={String(metrics?.rate_limited_requests ?? 0)}
          icon={<Gauge className="h-4 w-4" />}
        />
        <StatCard
          label={t("当前追踪 IP 桶", "Tracked IP Buckets")}
          value={String(metrics?.tracked_ips ?? 0)}
          icon={<ShieldCheck className="h-4 w-4" />}
        />
      </div>

      <Card className="border-border/80 bg-card/85">
        <CardHeader>
          <CardTitle className="text-base">{t("站点品牌、访问与注册策略", "Site Branding & Access")}</CardTitle>
          <CardDescription>
            {t(
              "实时生效并持久化至数据库，页脚备案号与站点名会立即同步更新。",
              "Persisted in database and applied live across the site."
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="min-w-0 space-y-1">
              <label className="text-xs text-muted-foreground">{t("站点名称", "Site Name")}</label>
              <Input value={appName} onChange={(e) => setAppName(e.target.value)} placeholder="NyaGallery" />
            </div>
            <div className="min-w-0 space-y-1">
              <label className="text-xs text-muted-foreground">{t("ICP 备案号（页脚显示）", "ICP Filing (Footer)")}</label>
              <Input
                value={icpBeian}
                onChange={(e) => setIcpBeian(e.target.value)}
                placeholder={t("留空则隐藏", "Leave blank to hide")}
              />
            </div>
            <div className="min-w-0 space-y-1">
              <label className="text-xs text-muted-foreground">{t("新用户注册模式", "Registration Mode")}</label>
              <SelectMenu
                ariaLabel={t("新用户注册模式", "Registration mode")}
                fullWidth
                value={regMode}
                onValueChange={(v) => setRegMode(v as SecurityPolicy["registration_mode"])}
                options={[
                  { value: "closed", label: t("关闭注册", "Closed") },
                  { value: "invite", label: t("仅邀请码注册", "Invite Only") },
                  { value: "open", label: t("开放注册", "Open") },
                ]}
              />
            </div>
          </div>

          <div className="space-y-2.5 pt-1">
            <div className="flex items-center gap-2.5">
              <Switch checked={allowGuest} onCheckedChange={setAllowGuest} />
              <span className="text-xs text-muted-foreground">
                {t("允许未登录访客浏览公开画廊作品", "Allow guests to browse public gallery assets")}
              </span>
            </div>
            <div className="flex items-start gap-2.5">
              <Switch checked={commentsEnabled} onCheckedChange={setCommentsEnabled} />
              <div className="space-y-0.5">
                <p className="text-xs font-medium text-foreground">
                  {t("启用作品评论区（可选模块，默认关闭）", "Enable artwork comments (optional, off by default)")}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  {t(
                    "关闭时会彻底隐藏详情页评论区并禁用评论 API；个人备案展示站建议保持关闭。",
                    "When off, the comment widget is hidden and comment endpoints return 403."
                  )}
                </p>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className="border-border/80 bg-card/85">
        <CardHeader>
          <CardTitle className="text-base">{t("令牌桶限流与 IP / UA 黑名单", "Rate Limiting & Denylists")}</CardTitle>
          <CardDescription>
            {t(
              "按客户端 IP 独立限流，并对登录/注册接口施加更严格阈值；支持单个 IP 与 CIDR 网段。",
              "Per-IP token-bucket rate limiter with stricter auth threshold and IP/CIDR + UA blocking."
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-2.5">
            <Switch checked={rateLimitEnabled} onCheckedChange={setRateLimitEnabled} />
            <span className="text-xs font-medium">{t("启用 API 令牌桶限流", "Enable API token-bucket rate limiter")}</span>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="min-w-0 space-y-1">
              <label className="text-xs text-muted-foreground">{t("每分钟请求数 (RPM)", "Requests / min")}</label>
              <Input type="number" min={10} value={rpm} onChange={(e) => setRpm(e.target.value)} />
            </div>
            <div className="min-w-0 space-y-1">
              <label className="text-xs text-muted-foreground">{t("突发容量 (Burst)", "Burst Capacity")}</label>
              <Input type="number" min={5} value={burst} onChange={(e) => setBurst(e.target.value)} />
            </div>
            <div className="min-w-0 space-y-1">
              <label className="text-xs text-muted-foreground">{t("认证接口 RPM（登录/注册）", "Auth RPM (login/register)")}</label>
              <Input type="number" min={5} value={authRpm} onChange={(e) => setAuthRpm(e.target.value)} />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <label className="text-xs text-muted-foreground">
                {t("封禁 IP / CIDR（每行一条）", "Blocked IPs / CIDRs (one per line)")}
              </label>
              <textarea
                rows={4}
                value={blockedIPs}
                onChange={(e) => setBlockedIPs(e.target.value)}
                placeholder={"192.0.2.10\n203.0.113.0/24"}
                className="w-full rounded-lg border border-border/80 bg-background/70 px-3 py-2 font-mono text-xs outline-none focus:border-primary"
              />
            </div>
            <div className="min-w-0 space-y-1">
              <label className="text-xs text-muted-foreground">
                {t("封禁 User-Agent 关键字（每行一条，不区分大小写）", "Blocked User-Agent substrings (one per line)")}
              </label>
              <textarea
                rows={4}
                value={blockedUAs}
                onChange={(e) => setBlockedUAs(e.target.value)}
                placeholder={"BadBot\nScraperX"}
                className="w-full rounded-lg border border-border/80 bg-background/70 px-3 py-2 font-mono text-xs outline-none focus:border-primary"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <Button size="sm" onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
              <Save className="mr-1.5 h-3.5 w-3.5" />
              {t("保存安全与站点配置", "Save Security Policy")}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
