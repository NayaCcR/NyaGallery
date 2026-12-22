import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Database,
  Download,
  FolderOpen,
  KeyRound,
  Loader2,
  Server,
  ShieldCheck,
  Sparkles,
  Terminal,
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
  Switch,
  useToast,
} from "@nayaccr/ui";
import { useI18n } from "@/components/providers/locale-provider";
import { api } from "@/lib/api";
import type { PluginRuntimeInfo, PythonProbeResult } from "@/lib/types";

export function SetupPage() {
  const { t } = useI18n();
  const { toast } = useToast();

  // 1. Database
  const [driver, setDriver] = useState("sqlite");
  const [dbPath, setDbPath] = useState("./storage/nyagallery-v2.db");
  const [dbHost, setDbHost] = useState("127.0.0.1");
  const [dbPort, setDbPort] = useState("5432");
  const [dbName, setDbName] = useState("nyagallery");
  const [dbUser, setDbUser] = useState("nyagallery");
  const [dbPassword, setDbPassword] = useState("");
  const [testing, setTesting] = useState(false);
  const [testedOk, setTestedOk] = useState(false);

  // 2. Storage & Access
  const [storageRoot, setStorageRoot] = useState("./storage");
  const [publicBaseUrl, setPublicBaseUrl] = useState(
    typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8080"
  );
  const [allowGuestView, setAllowGuestView] = useState(true);

  // 3. Redis (optional)
  const [redisEnabled, setRedisEnabled] = useState(false);
  const [redisHost, setRedisHost] = useState("127.0.0.1");
  const [redisPort, setRedisPort] = useState("6379");
  const [redisUsername, setRedisUsername] = useState("");
  const [redisPassword, setRedisPassword] = useState("");
  const [redisDB, setRedisDB] = useState("0");
  const [redisTesting, setRedisTesting] = useState(false);
  const [redisTestedOk, setRedisTestedOk] = useState(false);

  // 4. Python / uv runtime (optional)
  const [runtimeInfo, setRuntimeInfo] = useState<PluginRuntimeInfo | null>(null);
  const [pythonMode, setPythonMode] = useState<"skip" | "auto_uv" | "custom_python">("skip");
  const [pythonPath, setPythonPath] = useState("");
  const [uvPath, setUvPath] = useState("");
  const [uvMirrorUrl, setUvMirrorUrl] = useState("");
  const [prepareSharedEnv, setPrepareSharedEnv] = useState(true);
  const [uvBootstrapping, setUvBootstrapping] = useState(false);
  const [pythonProbing, setPythonProbing] = useState(false);
  const [pythonProbe, setPythonProbe] = useState<PythonProbeResult | null>(null);

  // 5. Auto-generated initial master account
  const [submitting, setSubmitting] = useState(false);
  const [createdCredentials, setCreatedCredentials] = useState<{
    username: string;
    password: string;
  } | null>(null);
  const [copiedField, setCopiedField] = useState<"user" | "pass" | "both" | null>(null);
  const [enteringLogin, setEnteringLogin] = useState(false);

  useEffect(() => {
    let active = true;
    void api
      .setupStatus()
      .then((st) => {
        if (!active) return;
        if (st.default_storage) setStorageRoot(st.default_storage);
        if (st.runtime_status) setRuntimeInfo(st.runtime_status);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const buildPayload = () => ({
    driver,
    db_path: driver === "sqlite" ? dbPath : undefined,
    db_host: driver !== "sqlite" ? dbHost : undefined,
    db_port: driver !== "sqlite" ? Number(dbPort) || undefined : undefined,
    db_name: driver !== "sqlite" ? dbName : undefined,
    db_user: driver !== "sqlite" ? dbUser : undefined,
    db_password: driver !== "sqlite" ? dbPassword : undefined,
    storage_root: storageRoot,
    public_base_url: publicBaseUrl,
    allow_guest_view: allowGuestView,
    redis_enabled: redisEnabled,
    redis_host: redisEnabled ? redisHost : undefined,
    redis_port: redisEnabled ? Number(redisPort) || 6379 : undefined,
    redis_username: redisEnabled ? redisUsername : undefined,
    redis_password: redisEnabled ? redisPassword : undefined,
    redis_db: redisEnabled ? Number(redisDB) || 0 : undefined,
    python_mode: pythonMode,
    python_path: pythonMode === "custom_python" ? pythonPath.trim() : undefined,
    uv_path: uvPath.trim() || undefined,
    uv_mirror_url: pythonMode === "auto_uv" ? uvMirrorUrl.trim() || undefined : undefined,
    auto_bootstrap_uv: pythonMode === "auto_uv",
    prepare_shared_env: pythonMode === "auto_uv" ? prepareSharedEnv : false,
  });

  const handleTestDB = async () => {
    setTesting(true);
    setTestedOk(false);
    try {
      const res = await api.setupTest(buildPayload());
      setTestedOk(true);
      toast({
        variant: "success",
        title: t("数据库连接成功", "Database connected"),
        description: `${res.driver.toUpperCase()} ready`,
      });
    } catch (err) {
      toast({
        variant: "error",
        title: t("连接失败", "Connection failed"),
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleTestRedis = async () => {
    setRedisTesting(true);
    setRedisTestedOk(false);
    try {
      await api.setupTestRedis({
        redis_enabled: true,
        redis_host: redisHost,
        redis_port: Number(redisPort) || 6379,
        redis_username: redisUsername,
        redis_password: redisPassword,
        redis_db: Number(redisDB) || 0,
      });
      setRedisTestedOk(true);
      toast({
        variant: "success",
        title: t("Redis 连接成功", "Redis connected"),
        description: `${redisHost}:${redisPort} / DB ${redisDB || "0"}`,
      });
    } catch (err) {
      toast({
        variant: "error",
        title: t("Redis 连接失败", "Redis connection failed"),
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRedisTesting(false);
    }
  };

  const handleBootstrapUV = async () => {
    setUvBootstrapping(true);
    try {
      const res = await api.setupBootstrapUV({
        storage_root: storageRoot,
        mirror_url: uvMirrorUrl.trim() || undefined,
        prepare_shared_env: prepareSharedEnv,
      });
      setRuntimeInfo(res.runtime);
      toast({
        variant: "success",
        title: t("便携版 uv 已就绪", "Portable uv ready"),
        description: res.result.shared_env_python
          ? `${res.result.version} · Python env ready`
          : `${res.result.version} (${res.result.source})`,
      });
    } catch (err) {
      toast({
        variant: "error",
        title: t("uv 安装失败", "uv bootstrap failed"),
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setUvBootstrapping(false);
    }
  };

  const handleProbePython = async () => {
    if (!pythonPath.trim()) return;
    setPythonProbing(true);
    setPythonProbe(null);
    try {
      const probe = await api.setupTestPython(pythonPath.trim());
      setPythonProbe(probe);
      if (probe.valid) {
        toast({
          variant: "success",
          title: t("Python 探测成功", "Python verified"),
          description: `${probe.version || probe.path}${probe.has_pip ? " · pip OK" : " · pip missing"}`,
        });
      } else {
        toast({
          variant: "error",
          title: t("Python 路径无效", "Invalid Python path"),
          description: probe.error || t("无法执行该解释器", "Unable to execute interpreter"),
        });
      }
    } catch (err) {
      toast({
        variant: "error",
        title: t("探测失败", "Probe failed"),
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setPythonProbing(false);
    }
  };

  const copyText = async (value: string, field: "user" | "pass" | "both") => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      toast({ variant: "success", title: t("已复制到剪贴板", "Copied to clipboard") });
      setTimeout(() => setCopiedField((prev) => (prev === field ? null : prev)), 2000);
    } catch {
      toast({ variant: "warning", title: t("请手动复制", "Please copy manually") });
    }
  };

  const handleGoToLogin = async () => {
    setEnteringLogin(true);
    // Wait briefly for the main server to come online after setup handover.
    for (let i = 0; i < 15; i++) {
      try {
        const res = await fetch("/api/v1/setup/status", { credentials: "include" });
        if (res.ok) {
          const json = (await res.json()) as { data?: { initialized?: boolean } };
          if (json.data?.initialized) break;
        }
      } catch {
        // server restarting between setup and serve
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    window.location.href = "/login";
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await api.setupApply(buildPayload());
      setCreatedCredentials({
        username: res.master_username || res.admin_username || "master",
        password: res.master_password,
      });
      toast({
        variant: "success",
        title: t("初始化完成", "Setup completed"),
        description: t(
          "已自动生成初始 Master 账号与密码，请务必保存后再前往登录。",
          "Initial Master account generated. Save the credentials before signing in."
        ),
      });
    } catch (err) {
      toast({
        variant: "error",
        title: t("初始化失败", "Setup failed"),
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (createdCredentials) {
    return (
      <div className="mx-auto flex min-h-screen max-w-xl items-center justify-center p-4 sm:p-8">
        <Card className="w-full border-border/80 bg-card/95 shadow-xl backdrop-blur">
          <CardHeader className="space-y-2">
            <div className="flex items-center gap-2 text-emerald-500">
              <CheckCircle2 className="h-5 w-5" />
              <span className="text-xs font-semibold uppercase tracking-wider">
                {t("初始化完成", "Setup Complete")}
              </span>
            </div>
            <CardTitle className="text-2xl">
              {t("初始 Master 账号已生成", "Initial Master Account Generated")}
            </CardTitle>
            <CardDescription>
              {t(
                "系统已自动创建最高权限组（master）账号与一次性初始密码。请妥善保存以下凭证，首次登录时必须修改密码。",
                "A root master account and one-time initial password have been generated. Save these credentials—you must change the password on first login."
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-3 rounded-xl border border-primary/35 bg-primary/5 p-4">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                    {t("用户名（Master）", "Username (Master)")}
                  </div>
                  <div className="mt-0.5 break-all font-mono text-base font-semibold select-all">
                    {createdCredentials.username}
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void copyText(createdCredentials.username, "user")}
                >
                  {copiedField === "user" ? (
                    <Check className="mr-1.5 h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  {copiedField === "user" ? t("已复制", "Copied") : t("复制", "Copy")}
                </Button>
              </div>

              <div className="border-t border-border/60 pt-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                    {t("一次性初始密码", "One-Time Initial Password")}
                  </div>
                  <div className="mt-0.5 break-all font-mono text-base font-semibold tracking-wide text-primary select-all">
                    {createdCredentials.password}
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void copyText(createdCredentials.password, "pass")}
                >
                  {copiedField === "pass" ? (
                    <Check className="mr-1.5 h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  {copiedField === "pass" ? t("已复制", "Copied") : t("复制", "Copy")}
                </Button>
              </div>
            </div>

            <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-3 text-xs leading-relaxed text-amber-700 dark:text-amber-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="space-y-1">
                <p className="font-medium">
                  {t(
                    "初始密码仅在此页面与服务端控制台输出一次，离开后无法再次查看明文。",
                    "This password is shown only once here and in the server console."
                  )}
                </p>
                <p className="text-[11px] opacity-90">
                  {t(
                    "首次登录时会强制要求设置新密码（用户名可选择性修改）。若遗忘密码，可在服务器终端运行：",
                    "First login requires setting a new password (username change is optional). If lost, reset via CLI:"
                  )}
                </p>
                <code className="block rounded bg-background/70 px-2 py-1 font-mono text-[11px] text-foreground">
                  nyagallery master reset-password
                </code>
              </div>
            </div>

            <div className="flex flex-col gap-2.5 sm:flex-row">
              <Button
                type="button"
                variant="outline"
                className="sm:w-auto"
                onClick={() =>
                  void copyText(
                    `Username: ${createdCredentials.username}\nPassword: ${createdCredentials.password}`,
                    "both"
                  )
                }
              >
                {copiedField === "both" ? (
                  <Check className="mr-1.5 h-4 w-4 text-emerald-500" />
                ) : (
                  <Copy className="mr-1.5 h-4 w-4" />
                )}
                {t("复制账号与密码", "Copy Both")}
              </Button>
              <Button
                type="button"
                className="flex-1"
                disabled={enteringLogin}
                onClick={() => void handleGoToLogin()}
              >
                {enteringLogin ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <ArrowRight className="mr-2 h-4 w-4" />
                )}
                {t("我已妥善保存，前往登录", "I Saved the Credentials, Sign In")}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto flex min-h-screen max-w-2xl items-center justify-center p-4 sm:p-8">
      <Card className="w-full border-border/80 bg-card/90 shadow-xl backdrop-blur">
        <CardHeader>
          <div className="flex items-center gap-2 text-primary">
            <Sparkles className="h-5 w-5" />
            <span className="text-xs font-semibold uppercase tracking-wider">NyaGallery Go Core</span>
          </div>
          <CardTitle className="text-2xl">{t("首次安装向导", "First-Run Setup Wizard")}</CardTitle>
          <CardDescription>
            {t(
              "配置数据库、归档存储根目录与可选 Redis / Python 运行时；系统将自动生成 32 字节加密密钥、写入 config.yaml，并生成一次性初始 Master 账号与强密码。",
              "Configure database, archival storage, and optional Redis & Python runtimes. A root master account with a one-time strong password will be auto-generated."
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-5">
            {/* Step 1: Database */}
            <div className="space-y-3 rounded-xl border border-border/70 bg-muted/30 p-4">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <Database className="h-4 w-4 text-primary" />
                {t("1. 数据库连接", "1. Database")}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="min-w-0 space-y-1">
                  <label className="block text-xs font-medium text-muted-foreground">{t("驱动类型", "Driver")}</label>
                  <SelectMenu
                    ariaLabel={t("驱动类型", "Database driver")}
                    fullWidth
                    value={driver}
                    onValueChange={(v) => {
                      setDriver(v);
                      setTestedOk(false);
                      if (v === "postgres") setDbPort("5432");
                      if (v === "mysql") setDbPort("3306");
                    }}
                    options={[
                      { value: "sqlite", label: t("SQLite（内置零依赖）", "SQLite (Built-in)") },
                      { value: "postgres", label: "PostgreSQL" },
                      { value: "mysql", label: "MySQL / MariaDB" },
                    ]}
                  />
                </div>
                {driver === "sqlite" ? (
                  <div className="min-w-0 space-y-1">
                    <label className="block text-xs font-medium text-muted-foreground">
                      {t("SQLite 文件路径", "SQLite Path")}
                    </label>
                    <Input value={dbPath} onChange={(e) => setDbPath(e.target.value)} required />
                  </div>
                ) : (
                  <div className="min-w-0 space-y-1">
                    <label className="block text-xs font-medium text-muted-foreground">
                      {t("数据库名", "Database Name")}
                    </label>
                    <Input value={dbName} onChange={(e) => setDbName(e.target.value)} required />
                  </div>
                )}
              </div>
              {driver !== "sqlite" && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-muted-foreground">{t("主机地址", "Host")}</label>
                    <Input value={dbHost} onChange={(e) => setDbHost(e.target.value)} required />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-muted-foreground">{t("端口", "Port")}</label>
                    <Input value={dbPort} onChange={(e) => setDbPort(e.target.value)} required />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-muted-foreground">{t("用户名", "User")}</label>
                    <Input value={dbUser} onChange={(e) => setDbUser(e.target.value)} required />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-muted-foreground">{t("密码", "Password")}</label>
                    <Input type="password" value={dbPassword} onChange={(e) => setDbPassword(e.target.value)} />
                  </div>
                </div>
              )}
              <div className="flex items-center gap-3 pt-1">
                <Button type="button" variant="outline" size="sm" onClick={handleTestDB} disabled={testing}>
                  {testing && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                  {t("测试连接", "Test Connection")}
                </Button>
                {testedOk && (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-500">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {t("连接正常", "Connected")}
                  </span>
                )}
              </div>
            </div>

            {/* Step 2: Storage & Access */}
            <div className="space-y-3 rounded-xl border border-border/70 bg-muted/30 p-4">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <FolderOpen className="h-4 w-4 text-primary" />
                {t("2. 归档目录与访问策略", "2. Storage & Access")}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">{t("存储根目录", "Storage Root")}</label>
                  <Input value={storageRoot} onChange={(e) => setStorageRoot(e.target.value)} required />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">
                    {t("对外访问地址", "Public Base URL")}
                  </label>
                  <Input value={publicBaseUrl} onChange={(e) => setPublicBaseUrl(e.target.value)} required />
                </div>
              </div>
              <div className="flex items-center justify-between pt-1">
                <div>
                  <p className="text-sm font-medium">{t("允许游客浏览公开非敏感作品", "Allow guest viewing")}</p>
                  <p className="text-xs text-muted-foreground">
                    {t(
                      "游客自动过滤私有资源及 R-18 / R-18G 内容",
                      "Guests automatically exclude private and R-18/R-18G assets"
                    )}
                  </p>
                </div>
                <Switch checked={allowGuestView} onCheckedChange={setAllowGuestView} />
              </div>
            </div>

            {/* Step 3: Optional Redis */}
            <div className="space-y-3 rounded-xl border border-border/70 bg-muted/30 p-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <Server className="h-4 w-4 text-primary" />
                  {t("3. Redis 缓存与分布式限流（可选）", "3. Redis Cache & Rate Limit (Optional)")}
                </div>
                <Switch
                  checked={redisEnabled}
                  onCheckedChange={(checked) => {
                    setRedisEnabled(checked);
                    setRedisTestedOk(false);
                  }}
                />
              </div>
              <p className="text-xs text-muted-foreground">
                {t(
                  "用于加速会话与 API Token 校验并提供原子令牌桶限流；未启用或 Redis 临时离线时自动无感降级为内存模式。",
                  "Accelerates session/API token lookup and provides atomic distributed rate limiting; gracefully falls back to in-memory if disabled or offline."
                )}
              </p>
              {redisEnabled && (
                <div className="space-y-3 pt-1">
                  <div className="grid gap-3 sm:grid-cols-3">
                    <div className="space-y-1 sm:col-span-2">
                      <label className="text-xs font-medium text-muted-foreground">{t("Redis 主机", "Host")}</label>
                      <Input
                        value={redisHost}
                        onChange={(e) => {
                          setRedisHost(e.target.value);
                          setRedisTestedOk(false);
                        }}
                        placeholder="127.0.0.1"
                        required
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-muted-foreground">{t("端口", "Port")}</label>
                      <Input
                        value={redisPort}
                        onChange={(e) => {
                          setRedisPort(e.target.value);
                          setRedisTestedOk(false);
                        }}
                        placeholder="6379"
                        required
                      />
                    </div>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-muted-foreground">
                        {t("用户名（可选）", "Username (optional)")}
                      </label>
                      <Input value={redisUsername} onChange={(e) => setRedisUsername(e.target.value)} />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-muted-foreground">
                        {t("密码（可选）", "Password (optional)")}
                      </label>
                      <Input
                        type="password"
                        value={redisPassword}
                        onChange={(e) => setRedisPassword(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-muted-foreground">{t("库编号 (DB)", "DB Index")}</label>
                      <Input value={redisDB} onChange={(e) => setRedisDB(e.target.value)} placeholder="0" />
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleTestRedis}
                      disabled={redisTesting}
                    >
                      {redisTesting && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                      {t("测试 Redis 连接", "Test Redis")}
                    </Button>
                    {redisTestedOk && (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-500">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {t("Redis 连接正常", "Redis connected")}
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Step 4: Optional Python / uv Runtime */}
            <div className="space-y-3 rounded-xl border border-border/70 bg-muted/30 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <Cpu className="h-4 w-4 text-primary" />
                  {t("4. Python / uv 插件运行时（可选）", "4. Python / uv Plugin Runtime (Optional)")}
                </div>
                {runtimeInfo && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {runtimeInfo.uv_available ? (
                      <Badge variant="success" className="text-[11px]">
                        {runtimeInfo.uv_version || "uv ready"} ({runtimeInfo.uv_source || "detected"})
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="text-[11px]">
                        {t("未检测到 uv", "uv not found")}
                      </Badge>
                    )}
                    {runtimeInfo.python_ready && (
                      <Badge variant="primary" className="text-[11px]">
                        {runtimeInfo.python_version || "Python"}
                      </Badge>
                    )}
                  </div>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                {t(
                  "仅 Python 插件（如 Pixiv / 微博抓取与扩展）需要。支持自动安装独立便携版 uv，也支持在配置文件中指定本机 Python / Conda 解释器。",
                  "Only needed for Python plugins. Supports auto-bootstrapping portable uv or pointing to an existing Python/Conda interpreter."
                )}
              </p>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-muted-foreground">
                  {t("运行时准备方式", "Runtime Mode")}
                </label>
                <SelectMenu
                  ariaLabel={t("运行时准备方式", "Python runtime mode")}
                  fullWidth
                  value={pythonMode}
                  onValueChange={(v) => setPythonMode(v as "skip" | "auto_uv" | "custom_python")}
                  options={[
                    { value: "skip", label: t("暂不配置（稍后可在管理后台随时安装或指定）", "Skip for now") },
                    {
                      value: "auto_uv",
                      label: t(
                        "自动使用 / 在线拉取独立便携版 uv（推荐，不污染系统或 Conda）",
                        "Auto-detect or download portable uv (Recommended)"
                      ),
                    },
                    {
                      value: "custom_python",
                      label: t("指定已有 Python / Conda 解释器路径", "Use custom Python / Conda path"),
                    },
                  ]}
                />
              </div>

              {pythonMode === "auto_uv" && (
                <div className="space-y-3 rounded-lg border border-border/60 bg-background/60 p-3 text-xs">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-muted-foreground">
                      {t("下载镜像前缀（可选，留空走 GitHub 官方发布源）", "Release Mirror URL (optional)")}
                    </label>
                    <Input
                      value={uvMirrorUrl}
                      onChange={(e) => setUvMirrorUrl(e.target.value)}
                      placeholder="https://github.com/astral-sh/uv/releases/latest/download"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="font-medium text-foreground">
                        {t("同时预热受管 Python 3.12 共享虚拟环境", "Pre-create managed Python 3.12 shared venv")}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        {t(
                          "文件完全隔离保存在 storage/runtimes/ 下，卸载或迁移直接复制目录即可。",
                          "Isolated under storage/runtimes/ for zero-pollution portability."
                        )}
                      </p>
                    </div>
                    <Switch checked={prepareSharedEnv} onCheckedChange={setPrepareSharedEnv} />
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleBootstrapUV}
                      disabled={uvBootstrapping}
                    >
                      {uvBootstrapping ? (
                        <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Download className="mr-1.5 h-3.5 w-3.5" />
                      )}
                      {t("立即安装便携版 uv", "Install Portable uv Now")}
                    </Button>
                    {runtimeInfo?.uv_path && (
                      <span className="truncate font-mono text-[11px] text-muted-foreground">
                        {runtimeInfo.uv_path}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {pythonMode === "custom_python" && (
                <div className="space-y-3 rounded-lg border border-border/60 bg-background/60 p-3 text-xs">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-muted-foreground">
                      {t("Python 可执行文件完整路径", "Python Executable Path")}
                    </label>
                    <Input
                      value={pythonPath}
                      onChange={(e) => {
                        setPythonPath(e.target.value);
                        setPythonProbe(null);
                      }}
                      placeholder="C:\ProgramData\miniconda3\envs\nyagallery-run\python.exe"
                      required
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-muted-foreground">
                      {t("可选：同时指定 uv 路径（用于无 pip 环境自动安装依赖）", "Optional: uv path (handles deps if pip is missing)")}
                    </label>
                    <Input
                      value={uvPath}
                      onChange={(e) => setUvPath(e.target.value)}
                      placeholder={t("留空将自动检测当前目录或 PATH 中的 uv", "Leave blank to auto-detect uv")}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleProbePython}
                      disabled={pythonProbing || !pythonPath.trim()}
                    >
                      {pythonProbing ? (
                        <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Terminal className="mr-1.5 h-3.5 w-3.5" />
                      )}
                      {t("探测 Python 与 pip", "Probe Python & pip")}
                    </Button>
                    {pythonProbe && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {pythonProbe.valid ? (
                          <>
                            <Badge variant="success">{pythonProbe.version || "Valid"}</Badge>
                            {pythonProbe.is_conda && <Badge variant="primary">Conda</Badge>}
                            <Badge variant={pythonProbe.has_pip ? "success" : "warning"}>
                              {pythonProbe.has_pip
                                ? "pip OK"
                                : t("未检出 pip（建议配合 uv）", "No pip (uv recommended)")}
                            </Badge>
                          </>
                        ) : (
                          <span className="text-destructive">{pythonProbe.error}</span>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Step 5: Auto-generated Initial Master Account */}
            <div className="space-y-2.5 rounded-xl border border-primary/30 bg-primary/5 p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <ShieldCheck className="h-4 w-4 text-primary" />
                  {t("5. 初始 Master 账号（自动生成）", "5. Initial Master Account (Auto-Generated)")}
                </div>
                <Badge variant="primary">master</Badge>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t(
                  "完成初始化时，系统将自动创建默认 master 超级管理员账号并生成 16 位高强度随机初始密码（在下一步页面和服务端控制台同时展示）。首次登录时系统将强制要求修改密码，并允许可选更改用户名。",
                  "Completing setup automatically creates the root master account with a 16-character random password shown on the next screen and in the server console. First login requires changing the password (with an optional username change)."
                )}
              </p>
              <div className="flex items-center gap-2 rounded-lg bg-background/60 px-2.5 py-1.5 text-[11px] text-muted-foreground">
                <KeyRound className="h-3.5 w-3.5 shrink-0 text-primary" />
                <span>
                  {t("后续随时可通过命令行管理：", "Manage anytime via CLI:")}{" "}
                  <code className="font-mono text-foreground">nyagallery master show | reset-password | rename</code>
                </span>
              </div>
            </div>

            <Button type="submit" className="w-full" disabled={submitting}>
              {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {t("保存配置并完成初始化", "Save Configuration & Initialize")}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
