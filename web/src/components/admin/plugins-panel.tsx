import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Cpu, Download, Loader2, Plug, RefreshCw, Save, Settings2, ShieldAlert, Terminal } from "lucide-react";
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
import type { PluginConfigFieldSchema, PluginView, PythonProbeResult } from "@/lib/types";

export function PluginsPanel() {
  const { t } = useI18n();
  const { toast } = useToast();
  const qc = useQueryClient();

  const pluginsQuery = useQuery({ queryKey: ["plugins", "list"], queryFn: () => api.listPlugins() });
  const runtimesQuery = useQuery({ queryKey: ["plugins", "runtimes"], queryFn: () => api.pluginRuntimes() });
  const logsQuery = useQuery({ queryKey: ["plugins", "logs"], queryFn: () => api.pluginSyncLogs(undefined, 25) });

  const scanMutation = useMutation({
    mutationFn: () => api.scanPlugins(),
    onSuccess: (items) => {
      qc.setQueryData(["plugins", "list"], items);
      toast({ variant: "success", title: t(`扫描完成，发现 ${items.length} 个插件`, `Found ${items.length} plugin(s)`) });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const [runtimePanelMode, setRuntimePanelMode] = useState<"none" | "uv" | "config">("none");
  const [mirrorUrl, setMirrorUrl] = useState("");
  const [prepareSharedEnv, setPrepareSharedEnv] = useState(true);
  const [forceDownload, setForceDownload] = useState(false);
  const [cfgPythonPath, setCfgPythonPath] = useState("");
  const [cfgUvPath, setCfgUvPath] = useState("");
  const [cfgAutoBootstrap, setCfgAutoBootstrap] = useState(false);
  const [probeResult, setProbeResult] = useState<PythonProbeResult | null>(null);

  const rt = runtimesQuery.data;

  useEffect(() => {
    if (!rt) return;
    setCfgPythonPath(rt.configured_python_path || "");
    setCfgUvPath(rt.configured_uv_path || "");
    setCfgAutoBootstrap(Boolean(rt.auto_bootstrap_uv));
  }, [rt?.configured_python_path, rt?.configured_uv_path, rt?.auto_bootstrap_uv]);

  const bootstrapUvMutation = useMutation({
    mutationFn: () =>
      api.bootstrapPluginUV({
        mirror_url: mirrorUrl.trim() || undefined,
        prepare_shared_env: prepareSharedEnv,
        force_download: forceDownload,
      }),
    onSuccess: (res) => {
      qc.setQueryData(["plugins", "runtimes"], res.runtime);
      toast({
        variant: "success",
        title: t("便携版 uv 已就绪", "Portable uv ready"),
        description: res.result.shared_env_python
          ? `${res.result.version} · shared Python ready`
          : `${res.result.version} (${res.result.source})`,
      });
    },
    onError: (err) => toast({ variant: "error", title: t("安装 uv 失败", "uv bootstrap failed"), description: String(err) }),
  });

  const probePythonMutation = useMutation({
    mutationFn: () => api.testPluginPython(cfgPythonPath.trim()),
    onSuccess: (res) => {
      setProbeResult(res);
      if (res.valid) {
        toast({
          variant: "success",
          title: t("Python 探测成功", "Python verified"),
          description: `${res.version || res.path}${res.has_pip ? " · pip OK" : " · pip missing"}`,
        });
      } else {
        toast({ variant: "error", title: t("Python 路径无效", "Invalid Python path"), description: res.error });
      }
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const saveRuntimeMutation = useMutation({
    mutationFn: () =>
      api.updatePluginRuntimeConfig({
        python_path: cfgPythonPath.trim(),
        uv_path: cfgUvPath.trim(),
        auto_bootstrap_uv: cfgAutoBootstrap,
      }),
    onSuccess: (updated) => {
      qc.setQueryData(["plugins", "runtimes"], updated);
      toast({ variant: "success", title: t("运行时配置已写入 config.yaml", "Runtime config saved") });
      setRuntimePanelMode("none");
    },
    onError: (err) => toast({ variant: "error", title: t("保存失败", "Save failed"), description: String(err) }),
  });

  return (
    <div className="space-y-4">
      <Card className="border-border/80 bg-card/85 p-4 text-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1.5">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Cpu className="h-4 w-4 text-primary" />
              {t("多语言插件运行时状态", "Multi-Language Plugin Runtimes")}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
              <Badge variant={rt?.wasm_ready ? "success" : "warning"}>WASM (wazero)</Badge>
              <Badge variant={rt?.native_ready ? "success" : "warning"}>Native Binary</Badge>
              <Badge variant={rt?.uv_available ? "success" : rt?.python_ready ? "primary" : "warning"}>
                {rt?.uv_available
                  ? `${rt.uv_version || "uv"} (${rt.uv_source || "ready"})`
                  : rt?.python_ready
                    ? `${rt.python_version || "Python"} (local)`
                    : "Python (missing)"}
              </Badge>
              {rt?.python_ready && rt?.uv_available && rt?.python_version && (
                <Badge variant="outline">{rt.python_version}</Badge>
              )}
              {rt?.python_is_conda && <Badge variant="primary">Conda</Badge>}
              {rt?.python_ready && (
                <Badge variant={rt.python_has_pip || rt.uv_available ? "success" : "warning"}>
                  {rt.python_has_pip ? "pip OK" : rt.uv_available ? "uv pip" : "no pip"}
                </Badge>
              )}
              {rt?.python_envs && rt.python_envs.length > 0 && (
                <span className="font-mono text-[11px]">envs: {rt.python_envs.join(", ")}</span>
              )}
            </div>
            {(rt?.uv_path || rt?.python_path) && (
              <div className="space-y-0.5 font-mono text-[11px] text-muted-foreground">
                {rt?.uv_path && <p className="truncate">uv: {rt.uv_path}</p>}
                {rt?.python_path && <p className="truncate">python: {rt.python_path}</p>}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant={runtimePanelMode === "uv" ? "default" : "outline"}
              onClick={() => setRuntimePanelMode((m) => (m === "uv" ? "none" : "uv"))}
            >
              <Download className="mr-1.5 h-3.5 w-3.5" />
              {rt?.uv_available ? t("更新 / 预热 uv", "Manage uv") : t("安装便携 uv", "Install uv")}
            </Button>
            <Button
              size="sm"
              variant={runtimePanelMode === "config" ? "default" : "outline"}
              onClick={() => setRuntimePanelMode((m) => (m === "config" ? "none" : "config"))}
            >
              <Settings2 className="mr-1.5 h-3.5 w-3.5" />
              {t("配置 Python 路径", "Configure Path")}
            </Button>
            <Button size="sm" variant="outline" onClick={() => scanMutation.mutate()} disabled={scanMutation.isPending}>
              {scanMutation.isPending ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
              )}
              {t("热扫描插件目录", "Scan Plugins")}
            </Button>
          </div>
        </div>

        {runtimePanelMode === "uv" && (
          <div className="mt-4 space-y-3 border-t border-border/60 pt-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1 sm:col-span-2">
                <label className="text-xs font-medium text-muted-foreground">
                  {t("下载镜像前缀（可选，留空从 GitHub Releases 官方下载）", "Mirror Base URL (optional)")}
                </label>
                <Input
                  value={mirrorUrl}
                  onChange={(e) => setMirrorUrl(e.target.value)}
                  placeholder="https://github.com/astral-sh/uv/releases/latest/download"
                />
              </div>
              <div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/25 px-3 py-2">
                <span>{t("预热共享 Python 3.12 环境", "Prepare shared Python 3.12 venv")}</span>
                <Switch checked={prepareSharedEnv} onCheckedChange={setPrepareSharedEnv} />
              </div>
              <div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/25 px-3 py-2">
                <span>{t("强制重新下载便携 uv", "Force re-download uv")}</span>
                <Switch checked={forceDownload} onCheckedChange={setForceDownload} />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="outline" onClick={() => setRuntimePanelMode("none")}>
                {t("取消", "Cancel")}
              </Button>
              <Button
                size="sm"
                onClick={() => bootstrapUvMutation.mutate()}
                disabled={bootstrapUvMutation.isPending}
              >
                {bootstrapUvMutation.isPending ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="mr-1.5 h-3.5 w-3.5" />
                )}
                {t("开始安装 / 预热", "Run Bootstrap")}
              </Button>
            </div>
          </div>
        )}

        {runtimePanelMode === "config" && (
          <div className="mt-4 space-y-3 border-t border-border/60 pt-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1 sm:col-span-2">
                <label className="text-xs font-medium text-muted-foreground">
                  {t("自定义 Python / Conda 路径（留空使用受管 uv 环境）", "Custom Python / Conda Path (blank = managed uv)")}
                </label>
                <div className="flex gap-2">
                  <Input
                    value={cfgPythonPath}
                    onChange={(e) => {
                      setCfgPythonPath(e.target.value);
                      setProbeResult(null);
                    }}
                    placeholder="C:\ProgramData\miniconda3\envs\nyagallery-run\python.exe"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!cfgPythonPath.trim() || probePythonMutation.isPending}
                    onClick={() => probePythonMutation.mutate()}
                  >
                    {probePythonMutation.isPending ? (
                      <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Terminal className="mr-1.5 h-3.5 w-3.5" />
                    )}
                    {t("探测", "Probe")}
                  </Button>
                </div>
                {probeResult && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    {probeResult.valid ? (
                      <>
                        <Badge variant="success">{probeResult.version}</Badge>
                        {probeResult.is_conda && <Badge variant="primary">Conda</Badge>}
                        <Badge variant={probeResult.has_pip ? "success" : "warning"}>
                          {probeResult.has_pip ? "pip OK" : t("缺少 pip（将由 uv 辅助安装依赖）", "no pip (uv fallback)")}
                        </Badge>
                      </>
                    ) : (
                      <span className="text-destructive">{probeResult.error}</span>
                    )}
                  </div>
                )}
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">
                  {t("自定义 uv 路径（可选）", "Custom uv Path (optional)")}
                </label>
                <Input
                  value={cfgUvPath}
                  onChange={(e) => setCfgUvPath(e.target.value)}
                  placeholder={t("留空自动检测受管目录 / 当前目录 / PATH", "Auto-detect managed / cwd / PATH")}
                />
              </div>
              <div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/25 px-3 py-2">
                <div>
                  <p className="font-medium">{t("缺 uv 时自动按需拉取", "Auto-bootstrap uv on demand")}</p>
                  <p className="text-[11px] text-muted-foreground">
                    {t("运行 Python 插件若缺 uv 将自动下载便携版", "Download portable uv automatically when needed")}
                  </p>
                </div>
                <Switch checked={cfgAutoBootstrap} onCheckedChange={setCfgAutoBootstrap} />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="outline" onClick={() => setRuntimePanelMode("none")}>
                {t("取消", "Cancel")}
              </Button>
              <Button
                size="sm"
                onClick={() => saveRuntimeMutation.mutate()}
                disabled={saveRuntimeMutation.isPending}
              >
                {saveRuntimeMutation.isPending ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="mr-1.5 h-3.5 w-3.5" />
                )}
                {t("保存运行时配置", "Save Runtime Config")}
              </Button>
            </div>
          </div>
        )}
      </Card>

      <div className="space-y-3">
        {(pluginsQuery.data || []).map((plugin) => (
          <PluginCard key={plugin.manifest.id} plugin={plugin} />
        ))}
      </div>

      <Card className="border-border/80 bg-card/85">
        <CardHeader className="pb-2">
          <CardTitle className="text-base">{t("最近抓取日志", "Recent Sync Logs")}</CardTitle>
        </CardHeader>
        <CardContent className="divide-y divide-border/60 p-0 text-xs">
          {(logsQuery.data || []).length === 0 ? (
            <p className="p-5 text-center text-muted-foreground">{t("暂无插件抓取记录", "No sync logs yet")}</p>
          ) : (
            (logsQuery.data || []).map((log) => (
              <div key={log.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-semibold">{log.plugin_id}</span>
                    <span className="truncate text-muted-foreground">{log.target_input}</span>
                  </div>
                  {log.error_message && <p className="truncate text-[11px] text-destructive">{log.error_message}</p>}
                  {log.asset_keys.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {log.asset_keys.slice(0, 6).map((ak) => (
                        <Link key={ak} to="/asset/$key" params={{ key: ak }} className="font-mono text-[11px] text-primary hover:underline">
                          {ak}
                        </Link>
                      ))}
                    </div>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-muted-foreground">
                    {log.assets_created} img · {log.posts_created} post
                  </span>
                  <Badge variant={log.status === "succeeded" ? "success" : log.status === "failed" ? "destructive" : "primary"}>
                    {log.status}
                  </Badge>
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function PluginCard({ plugin }: { plugin: PluginView }) {
  const { t } = useI18n();
  const { toast } = useToast();
  const qc = useQueryClient();
  const m = plugin.manifest;

  const [expanded, setExpanded] = useState(false);
  const [formState, setFormState] = useState<Record<string, unknown>>(plugin.config || {});

  useEffect(() => {
    setFormState(plugin.config || {});
  }, [plugin.config]);

  const toggleMutation = useMutation({
    mutationFn: (enable: boolean) => (enable ? api.enablePlugin(m.id) : api.disablePlugin(m.id, false)),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["plugins", "list"] });
      toast({ variant: "success", title: plugin.enabled ? t("插件已停用", "Plugin disabled") : t("插件已启用", "Plugin enabled") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const saveConfigMutation = useMutation({
    mutationFn: () => api.savePluginConfig(m.id, formState),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["plugins", "list"] });
      toast({ variant: "success", title: t("插件配置已加密保存", "Plugin config saved") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const schema = m.config_schema || [];

  return (
    <Card className="border-border/80 bg-card/85">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Plug className="h-4 w-4 text-primary" />
              <CardTitle className="text-base">{m.name}</CardTitle>
              <span className="font-mono text-xs text-muted-foreground">v{m.version}</span>
              <Badge variant="primary">{m.runtime}</Badge>
              {m.env_scope && <Badge>{m.env_scope}</Badge>}
              {plugin.bundled && <Badge variant="outline">{t("内置", "Bundled")}</Badge>}
            </div>
            {m.description && <CardDescription className="text-xs">{m.description}</CardDescription>}
            <div className="flex flex-wrap gap-1 pt-1">
              {(m.provides || []).map((c) => (
                <Badge key={c} variant="success" className="font-mono text-[10px]">
                  provides:{c}
                </Badge>
              ))}
              {(m.requires || []).map((c) => (
                <Badge key={c} variant="warning" className="font-mono text-[10px]">
                  requires:{c}
                </Badge>
              ))}
              {(m.optional_requires || []).map((c) => (
                <Badge key={c} variant="outline" className="font-mono text-[10px]">
                  opt:{c}
                </Badge>
              ))}
              {(m.permissions || []).map((p) => (
                <span key={p} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                  {p}
                </span>
              ))}
            </div>
            {plugin.last_error && (
              <p className="flex items-center gap-1 pt-1 text-xs text-destructive">
                <ShieldAlert className="h-3.5 w-3.5" />
                {plugin.last_error}
              </p>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {schema.length > 0 && (
              <Button variant="outline" size="sm" onClick={() => setExpanded((v) => !v)}>
                {expanded ? t("收起配置", "Hide Config") : t("配置凭据", "Configure")}
              </Button>
            )}
            <Switch
              checked={plugin.enabled}
              disabled={toggleMutation.isPending}
              onCheckedChange={(checked) => toggleMutation.mutate(checked)}
            />
          </div>
        </div>
      </CardHeader>

      {expanded && schema.length > 0 && (
        <CardContent className="space-y-3 border-t border-border/60 pt-4">
          <div className="grid gap-3 sm:grid-cols-2">
            {schema.map((field) => (
              <SchemaFieldInput
                key={field.key}
                field={field}
                value={formState[field.key]}
                onChange={(val) => setFormState((prev) => ({ ...prev, [field.key]: val }))}
              />
            ))}
          </div>
          <div className="flex justify-end">
            <Button size="sm" onClick={() => saveConfigMutation.mutate()} disabled={saveConfigMutation.isPending}>
              <Save className="mr-1.5 h-3.5 w-3.5" />
              {t("加密保存配置", "Save Encrypted Config")}
            </Button>
          </div>
        </CardContent>
      )}
    </Card>
  );
}

function SchemaFieldInput({
  field,
  value,
  onChange,
}: {
  field: PluginConfigFieldSchema;
  value: unknown;
  onChange: (next: unknown) => void;
}) {
  if (field.type === "boolean") {
    return (
      <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/25 px-3 py-2">
        <div>
          <p className="text-xs font-medium">{field.label}</p>
          {field.description && <p className="text-[11px] text-muted-foreground">{field.description}</p>}
        </div>
        <Switch checked={Boolean(value)} onCheckedChange={onChange} />
      </div>
    );
  }
  if (field.type === "select" && field.options?.length) {
    return (
      <div className="min-w-0 space-y-1">
        <label className="block text-xs font-medium text-muted-foreground">{field.label}</label>
        <SelectMenu
          ariaLabel={field.label}
          fullWidth
          value={String(value ?? field.default ?? field.options[0].value)}
          onValueChange={onChange}
          options={field.options}
        />
      </div>
    );
  }
  return (
    <div className="min-w-0 space-y-1">
      <label className="block text-xs font-medium text-muted-foreground">{field.label}</label>
      <Input
        type={field.type === "secret" ? "password" : field.type === "number" ? "number" : "text"}
        value={String(value ?? "")}
        placeholder={field.placeholder || (field.type === "secret" ? "••••••••" : "")}
        onChange={(e) => onChange(field.type === "number" ? Number(e.target.value) : e.target.value)}
      />
      {field.description && <p className="text-[11px] text-muted-foreground">{field.description}</p>}
    </div>
  );
}
