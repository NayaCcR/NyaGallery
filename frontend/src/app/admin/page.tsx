"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import {
  ChevronRight,
  Database,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { ADMIN_SECTION_ICONS } from "@/lib/admin-section-icons";
import { Button } from "@/components/ui/button";
import { AdminAccountsPanel } from "@/components/admin/admin-accounts-panel";
import { AdminDeveloperPanel } from "@/components/admin/admin-developer-panel";
import { AdminMaintenancePanel } from "@/components/admin/admin-maintenance-panel";
import { AdminMisskeyPanel } from "@/components/admin/admin-misskey-panel";
import { AdminXPanel } from "@/components/admin/admin-x-panel";
import { AdminFanboxPanel } from "@/components/admin/admin-fanbox-panel";
import { AdminOperationsPanel } from "@/components/admin/admin-operations-panel";
import { AdminPixivPanel } from "@/components/admin/admin-pixiv-panel";
import { AdminSyncCenterPanel } from "@/components/admin/admin-sync-center-panel";
import type { SyncBulkAction } from "@/components/admin/admin-sync-log-list";
import { AdminSecurityPanel } from "@/components/admin/admin-security-panel";
import { AdminRegistrationPanel } from "@/components/admin/admin-registration-panel";
import { AdminTagsPanel } from "@/components/admin/admin-tags-panel";
import { AdminAccessPanel } from "@/components/admin/admin-access-panel";
import { AdminMigrationPanel } from "@/components/admin/admin-migration-panel";
import { AdminPluginsPanel } from "@/components/admin/admin-plugins-panel";
import { usePlugins } from "@/hooks/use-plugins";
import { useAuth } from "@/components/providers/auth-provider";
import { useI18n } from "@/components/providers/locale-provider";
import { useToast } from "@/components/providers/toast-provider";
import { NyaApi } from "@/lib/api";
import {
  canAccessAdminSection,
  getAdminSectionHref,
  getAdminSectionsForRole,
  getVisibleAdminSection,
  normalizeAdminSection,
  type AdminSection,
} from "@/lib/admin-sections";
import { useAdminAccounts } from "@/hooks/admin/use-admin-accounts";
import { useAdminAction } from "@/hooks/admin/use-admin-action";
import { useAdminDeveloper } from "@/hooks/admin/use-admin-developer";
import { useAdminOperations } from "@/hooks/admin/use-admin-operations";
import { useAdminPixivCredentials } from "@/hooks/admin/use-admin-pixiv-credentials";
import { useAdminPixivLogs } from "@/hooks/admin/use-admin-pixiv-logs";
import { useAdminPixivOAuth } from "@/hooks/admin/use-admin-pixiv-oauth";
import { useAdminMisskey } from "@/hooks/admin/use-admin-misskey";
import { useAdminX } from "@/hooks/admin/use-admin-x";
import { useAdminFanbox } from "@/hooks/admin/use-admin-fanbox";
import { useAdminPixivSettings } from "@/hooks/admin/use-admin-pixiv-settings";
import { useAdminSyncLogs } from "@/hooks/admin/use-admin-sync-logs";
import { useAdminSecurity } from "@/hooks/admin/use-admin-security";
import { useAdminTags } from "@/hooks/admin/use-admin-tags";
import { useUnsavedChangesGuard } from "@/hooks/use-unsaved-changes-guard";
import type { PixivAuthMode, PixivSyncOptions, PixivSyncResponse, Role, SyncTarget } from "@/lib/types";

const PIXIV_AUTH_MODE_KEY = "nya.admin.pixivAuthMode";
const PIXIV_AUTH_MODES: PixivAuthMode[] = ["public", "oauth_local", "oauth", "oauth_manual", "refresh_token", "cookie", "local_import"];
import { countPixivResults, parsePixivTargets, resolvePixivSyncKind, runPixivTargets, type PixivTargetResult } from "@/lib/pixiv-targets";

type PixivMode = "pid" | "user";
type PixivSourceMode = "artist_works" | "bookmarks" | "following" | "search_tag" | "ranking";

export default function AdminPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const qc = useQueryClient();
  const { token, ready, me } = useAuth();
  const { t } = useI18n();
  const toast = useToast();
  const isAdmin = Boolean(me?.permissions?.includes("admin"));
  const isDeveloper = Boolean(me?.permissions?.includes("developer"));
  // A platform is usable only if the role allows it AND its official plugin is enabled.
  const { isSectionAvailable, ready: pluginsReady } = usePlugins();
  const platformOn = (section: AdminSection) => pluginsReady && canAccessAdminSection(me?.role, section) && isSectionAvailable(section);
  const canPixivSync = platformOn("pixiv");
  const canMisskeySync = platformOn("misskey");
  const canXSync = platformOn("x");
  const canFanboxSync = platformOn("fanbox");
  const rawSection = searchParams?.get("section");
  const requestedSection = normalizeAdminSection(rawSection);
  const visibleSection = getVisibleAdminSection(me?.role, requestedSection);
  const activeSection = visibleSection && !isSectionAvailable(visibleSection) ? "plugins" : visibleSection;
  const allowedSections = getAdminSectionsForRole(me?.role).filter(isSectionAvailable);
  const sectionLabel = activeSection ? t(`admin.sections.${activeSection}`) : t("nav.admin");
  const sectionDescription = activeSection ? t(`admin.sections.descriptions.${activeSection}`) : "";

  const [pid, setPid] = useState("");
  const [pixivTargetResults, setPixivTargetResults] = useState<PixivTargetResult[]>([]);
  const [pixivUid, setPixivUid] = useState("");
  const [pixivMode, setPixivMode] = useState<PixivMode>("pid");
  const [pixivSourceMode, setPixivSourceMode] = useState<PixivSourceMode>("artist_works");
  const [pixivRestrict, setPixivRestrict] = useState<string>("public");
  const [pixivAuthMode, setPixivAuthModeState] = useState<PixivAuthMode>("public");
  // Remember the last Pixiv auth mode so a remembered saved token/cookie is actually used after reload.
  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(PIXIV_AUTH_MODE_KEY) as PixivAuthMode | null;
      if (stored && PIXIV_AUTH_MODES.includes(stored)) setPixivAuthModeState(stored);
    } catch {
      /* storage unavailable */
    }
  }, []);
  const setPixivAuthMode = useCallback((mode: PixivAuthMode) => {
    setPixivAuthModeState(mode);
    try {
      window.localStorage.setItem(PIXIV_AUTH_MODE_KEY, mode);
    } catch {
      /* storage unavailable */
    }
  }, []);
  const {
    logs: pixivLogs,
    pollingMode: pixivPollingMode,
    lastUpdatedAt: pixivLastUpdatedAt,
    refreshPixivLogs,
  } = useAdminPixivLogs({ enabled: !!token && canPixivSync && activeSection === "pixiv", onError: toast.error });
  const { busy, run } = useAdminAction({ onError: toast.error, onSuccess: toast.success });
  const [rebuildResult, setRebuildResult] = useState<string | null>(null);
  const {
    pixivConfig,
    pixivLimit,
    setPixivLimit,
    pixivRebuildDb,
    setPixivRebuildDb,
    pixivGenerateCache,
    setPixivGenerateCache,
    pixivDryRun,
    setPixivDryRun,
    pixivPublicFirst,
    setPixivPublicFirst,
    pixivMakePublic,
    setPixivMakePublic,
    pixivDelay,
    setPixivDelay,
    pixivMaxRetries,
    setPixivMaxRetries,
    pixivRetryBase,
    setPixivRetryBase,
    pixivRetryMax,
    setPixivRetryMax,
    pixivConcurrency,
    setPixivConcurrency,
    pixivStorageStrategy,
    setPixivStorageStrategy,
    loadPixivConfig,
  } = useAdminPixivSettings({ onError: toast.error });
  const {
    setLastPixivUser,
    pixivRefreshToken,
    setPixivRefreshToken,
    pixivSavedTokenId,
    setPixivSavedTokenId,
    pixivTokenLabel,
    setPixivTokenLabel,
    pixivSavedTokens,
    pixivTokenDrafts,
    setPixivTokenDrafts,
    pixivSavedCookieId,
    setPixivSavedCookieId,
    pixivCookieLabel,
    setPixivCookieLabel,
    pixivSavedCookies,
    pixivCookieDrafts,
    setPixivCookieDrafts,
    pixivCookie,
    setPixivCookie,
    loadPixivTokensFor,
    loadPixivCookiesFor,
    saveCurrentPixivToken,
    saveCurrentPixivCookie,
    updatePixivTokenLabel,
    updatePixivCookieLabel,
    revokePixivSavedToken,
    revokePixivSavedCookie,
  } = useAdminPixivCredentials({
    run,
    onError: toast.error,
    username: me?.username ?? "",
  });
  const {
    pixivVisibleSession,
    pixivOAuthCallback,
    setPixivOAuthCallback,
    pixivOAuthVerifier,
    pixivOAuthUrl,
    pixivOAuthInputKind,
    pixivOAuthOpenInputUrl,
    pixivOAuthStartUrl,
    pixivOAuthHintText,
    pixivVisibleLoginDisabledReason,
    startPixivOAuth,
    exchangePixivOAuth,
    startVisiblePixivLogin,
  } = useAdminPixivOAuth({
    busy,
    run,
    supportsBrowserOAuthLogin: pixivConfig?.supports_browser_oauth_login,
    setPixivRefreshToken,
    setLastPixivUser,
    onError: toast.error,
    onSuccess: toast.success,
  });
  const {
    newUser,
    setNewUser,
    passwordDraft,
    setPasswordDraft,
    userPasswordDrafts,
    setUserPasswordDrafts,
    users,
    replaceUsers,
    tokenTarget,
    setTokenTarget,
    tokenLabel,
    setTokenLabel,
    tokenScopes,
    setTokenScopes,
    updateTokenScopes,
    issuedToken,
    apiTokens,
    loadTokensFor,
    loadUserTokens,
    loadUsers,
    revokeUserToken,
    issueTokenForTarget,
    createUser,
    changePassword,
    resetUserPassword,
  } = useAdminAccounts({ run, onError: toast.error });
  const misskey = useAdminMisskey({ run, onError: toast.error, username: me?.username ?? "" });
  const {
    logs: misskeyLogs,
    pollingMode: misskeyPollingMode,
    lastUpdatedAt: misskeyLastUpdatedAt,
    refresh: refreshMisskeyLogs,
  } = useAdminSyncLogs({
    enabled: !!token && canMisskeySync && activeSection === "misskey",
    onError: toast.error,
    loader: (limit) => NyaApi.misskeyLogs(limit),
  });
  const x = useAdminX({ run, onError: toast.error, username: me?.username ?? "" });
  const {
    logs: xLogs,
    pollingMode: xPollingMode,
    lastUpdatedAt: xLastUpdatedAt,
    refresh: refreshXLogs,
  } = useAdminSyncLogs({
    enabled: !!token && canXSync && activeSection === "x",
    onError: toast.error,
    loader: (limit) => NyaApi.xLogs(limit),
  });
  const fanbox = useAdminFanbox({ run, onError: toast.error, username: me?.username ?? "" });
  const {
    logs: fanboxLogs,
    pollingMode: fanboxPollingMode,
    lastUpdatedAt: fanboxLastUpdatedAt,
    refresh: refreshFanboxLogs,
  } = useAdminSyncLogs({
    enabled: !!token && canFanboxSync && activeSection === "fanbox",
    onError: toast.error,
    loader: (limit) => NyaApi.fanboxLogs(limit),
  });
  const {
    filteredTags,
    tagFilter,
    setTagFilter,
    aliasDrafts,
    setAliasDrafts,
    implicationDrafts,
    setImplicationDrafts,
    summaryPath,
    loadTags,
    saveAliases,
    saveImplications,
    exportTagSummary,
  } = useAdminTags({ run });

  const {
    uploadHistory,
    uploadLogs,
    transcodeJobs,
    error: opsError,
    pollingMode: opsPollingMode,
    lastUpdatedAt: opsLastUpdatedAt,
    refreshOperations,
  } = useAdminOperations({
    enabled: !!token && canAccessAdminSection(me?.role, "operations") && activeSection === "operations",
    onError: toast.error,
  });
  const {
    securityDraft,
    accessLogs,
    accessLogFilter,
    setAccessLogFilter,
    accessLogAsset,
    setAccessLogAsset,
    accessLogUser,
    setAccessLogUser,
    accessLogType,
    setAccessLogType,
    accessLogAfter,
    setAccessLogAfter,
    accessLogBefore,
    setAccessLogBefore,
    roleLimitTarget,
    setRoleLimitTarget,
    userLimitTarget,
    setUserLimitTarget,
    loadSecurity,
    saveSecurity,
    patchSecurity,
    patchRoleLimit,
    patchUserLimit,
  } = useAdminSecurity({ run, onUsersLoaded: replaceUsers });
  const {
    configResponse,
    configDraft,
    setConfigDraft,
    loadDeveloperConfig,
    saveDeveloperConfig,
    consoleStatus,
    loadDeveloperConsole,
    consolePasswordDraft,
    setConsolePasswordDraft,
    resetConsolePassword,
  } = useAdminDeveloper({ run, onError: toast.error });
  const hasUnsavedConfig = Boolean(
    configDraft && configResponse && JSON.stringify(configDraft) !== JSON.stringify(configResponse.config),
  );
  const discardConfigDraft = useCallback(() => {
    setConfigDraft(configResponse?.config ?? null);
  }, [configResponse, setConfigDraft]);
  const confirmDiscardConfig = useUnsavedChangesGuard({
    dirty: hasUnsavedConfig,
    message: t("admin.page.unsavedConfigConfirm"),
    onDiscard: discardConfigDraft,
  });

  useEffect(() => {
    if (!ready || !token || !activeSection) return;
    if (requestedSection !== activeSection || (rawSection && rawSection !== activeSection)) {
      router.replace(getAdminSectionHref(activeSection));
    }
  }, [activeSection, rawSection, ready, requestedSection, router, token]);

  useEffect(() => {
    if (!token || !isAdmin || activeSection !== "tags") return;
    void loadTags();
  }, [activeSection, isAdmin, loadTags, token]);

  useEffect(() => {
    if (!token || !isAdmin || activeSection !== "security") return;
    void loadSecurity();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSection, isAdmin, token]);

  useEffect(() => {
    if (!token || !isAdmin || activeSection !== "accounts") return;
    void loadUsers();
  }, [activeSection, isAdmin, loadUsers, token]);

  useEffect(() => {
    if (!token || !isDeveloper || !activeSection) return;
    if (activeSection === "developer") {
      void loadDeveloperConfig();
      void loadDeveloperConsole();
      void loadUsers();
    }
    if (activeSection === "maintenance") {
      void loadDeveloperConfig();
    }
  }, [activeSection, isDeveloper, loadDeveloperConfig, loadDeveloperConsole, loadUsers, token]);

  useEffect(() => {
    if (!token || !canPixivSync || activeSection !== "pixiv") return;
    void loadPixivConfig();
  }, [activeSection, canPixivSync, loadPixivConfig, token]);

  useEffect(() => {
    if (!token || !canMisskeySync || activeSection !== "misskey") return;
    void misskey.loadConfig();
    if (me?.username) void misskey.loadTokensFor(me.username, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSection, canMisskeySync, me?.username, token]);

  useEffect(() => {
    if (!token || !canXSync || activeSection !== "x") return;
    void x.loadConfig();
    if (me?.username) void x.loadTokensFor(me.username, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSection, canXSync, me?.username, token]);

  useEffect(() => {
    if (!token || !canFanboxSync || activeSection !== "fanbox") return;
    void fanbox.loadConfig();
    if (me?.username) void fanbox.loadSessionsFor(me.username, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSection, canFanboxSync, me?.username, token]);

  useEffect(() => {
    if (!token || !me || me.role === "guest") return;
    setTokenTarget(me.username);
    void loadTokensFor(me.username, false);
    if (canPixivSync) {
      void loadPixivTokensFor(me.username, false);
      void loadPixivCookiesFor(me.username, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, me?.username, me?.role, canPixivSync]);

  useEffect(() => {
    if (!isAdmin && (pixivAuthMode === "oauth_local" || pixivAuthMode === "oauth_manual")) {
      setPixivAuthMode("public");
    }
  }, [isAdmin, pixivAuthMode, setPixivAuthMode]);

  if (!ready) {
    return (
      <div className="container max-w-md py-16 text-center">
        <h1 className="mb-2 text-lg font-semibold">{t("admin.page.checkingAuth")}</h1>
        <p className="text-sm text-muted-foreground">{t("admin.page.checkingAuthDescription")}</p>
      </div>
    );
  }

  if (!token) {
    return (
      <div className="container max-w-md py-16 text-center">
        <h1 className="mb-2 text-lg font-semibold">{t("common.loginRequired")}</h1>
        <p className="text-sm text-muted-foreground">{t("admin.page.loginDescription")}</p>
        <Button className="mt-4" onClick={() => router.push("/login")}>
          {t("auth.goLogin")}
        </Button>
      </div>
    );
  }

  async function startTranscode(assetKey: string) {
    await run(
      `transcode-${assetKey}`,
      () => NyaApi.startTranscode(assetKey),
      (result) => (result.status === "already_running" ? t("admin.page.transcodeAlreadyRunning") : t("admin.page.transcodeQueued"))
    );
    await refreshOperations(false);
  }

  /** Bulk visibility / transcode-retry for assets of selected sync logs; refreshes that platform's log feed once. */
  async function syncBulkAction(action: SyncBulkAction, assetKeys: string[], refresh: (showError?: boolean) => Promise<unknown>) {
    if (assetKeys.length === 0) return;
    if (action === "retry") {
      await run(
        "sync-bulk",
        () => NyaApi.bulkRetryTranscode(assetKeys),
        (result) => t("admin.syncLogs.retryDone", { queued: result.queued, running: result.running, skipped: result.skipped + result.denied })
      );
    } else {
      await run(
        "sync-bulk",
        () => NyaApi.bulkAssetVisibility(assetKeys, action),
        (result) =>
          t(action === "public" ? "admin.syncLogs.publicDone" : "admin.syncLogs.privateDone", { updated: result.updated, skipped: result.skipped })
      );
    }
    await refresh(false);
  }

  async function retryTranscodeBatch(assetKeys: string[]) {
    const unique = Array.from(new Set(assetKeys));
    if (unique.length === 0) return;
    await run(
      "transcode-batch",
      async () => {
        const counts = { queued: 0, running: 0, failed: 0 };
        let firstError: unknown = null;
        for (const assetKey of unique) {
          try {
            const result = await NyaApi.startTranscode(assetKey);
            if (result.status === "already_running") counts.running += 1;
            else counts.queued += 1;
          } catch (err) {
            counts.failed += 1;
            firstError ??= err;
          }
        }
        if (counts.failed === unique.length && firstError) throw firstError;
        return counts;
      },
      (counts) => t("admin.page.transcodeBatchDone", counts)
    );
    await refreshOperations(false);
  }

  async function cancelAllTranscode() {
    if (!window.confirm(t("admin.page.cancelAllTranscodeConfirm"))) return;
    await run(
      "cancel-all-transcode",
      () => NyaApi.cancelAllTranscode(),
      (result) => t("admin.page.cancelAllTranscodeDone", { count: result.cancelled })
    );
    await refreshOperations(false);
  }

  /** Pixiv request options from the Pixiv section's remembered auth / fetch settings (shared with the sync center). */
  function buildPixivOptions(kind: "pid" | "user" | "bookmarks" = "pid"): PixivSyncOptions {
    const auth_mode = pixivAuthMode;
    return {
      auth_mode,
      refresh_token: pixivSavedTokenId ? undefined : pixivRefreshToken.trim() || undefined,
      pixiv_token_id: pixivSavedTokenId || undefined,
      cookie: auth_mode === "cookie" && !pixivSavedCookieId ? pixivCookie.trim() : undefined,
      pixiv_cookie_id: auth_mode === "cookie" ? pixivSavedCookieId || undefined : undefined,
      storage_strategy: pixivStorageStrategy,
      public_first: pixivPublicFirst,
      make_public: pixivMakePublic,
      rebuild_db: pixivRebuildDb,
      generate_cache: pixivGenerateCache,
      limit: kind !== "pid" ? pixivLimit : undefined,
      request_delay_seconds: pixivDelay,
      max_retries: pixivMaxRetries,
      retry_base_seconds: pixivRetryBase,
      retry_max_seconds: pixivRetryMax,
      concurrency: pixivConcurrency,
      dry_run: pixivDryRun,
      restrict: kind === "bookmarks" ? pixivRestrict : undefined,
    };
  }

  async function syncPixiv(retryTarget?: string, retryKind?: string) {
    if (busy === "pixiv") return;
    const kind = resolvePixivSyncKind(pixivMode, pixivSourceMode, retryKind);
    if (!kind) {
      toast.error(t("admin.pixiv.unsupportedRetryKind"));
      return;
    }
    const auth_mode = pixivAuthMode;
    if (auth_mode === "local_import") {
      toast.error(t("admin.page.localImportSoon"));
      return;
    }
    if (auth_mode === "cookie" && !pixivSavedCookieId && !pixivCookie.trim()) {
      toast.error(t("admin.page.cookieRequired"));
      return;
    }
    if (
      ["refresh_token", "oauth", "oauth_local", "oauth_manual"].includes(auth_mode) &&
      !pixivSavedTokenId &&
      !pixivRefreshToken.trim() &&
      !pixivConfig?.has_env_refresh_token
    ) {
      toast.error(t("admin.page.tokenRequired"));
      return;
    }
    const options = buildPixivOptions(kind);
    const describeResponse = (response: PixivSyncResponse) => pixivDryRun
      ? t("admin.page.dryRunDone", { count: response.preview?.length ?? 0 })
      : response.status === "queued"
        ? t("admin.page.queued", { id: response.sync_job_id ?? "queued" })
        : t("admin.page.syncDone", { files: response.sync.length, jobs: response.jobs?.length ?? 0 });
    if (kind === "pid") {
      const targets = parsePixivTargets(retryTarget ?? pid);
      if (!targets.length) {
        toast.error(t("admin.pixiv.pidRequired"));
        return;
      }
      const updateResults = (updates: PixivTargetResult[]) => {
        setPixivTargetResults((previous) => {
          if (retryTarget === undefined) return updates;
          const retried = new Set(updates.map((item) => item.pid ?? item.input));
          return [...previous.filter((item) => !retried.has(item.pid ?? item.input)), ...updates];
        });
      };
      const results = await run("pixiv", () => runPixivTargets(
        targets,
        async (target) => describeResponse(await NyaApi.syncPixivPid(target, options)),
        updateResults,
      ), (items) => t("admin.pixiv.batchSummary", countPixivResults(items)));
      if (results) {
        setRebuildResult(JSON.stringify(results, null, 2));
        qc.invalidateQueries({ queryKey: ["search"] });
        await refreshPixivLogs(false);
        await refreshOperations(false);
      }
      return;
    }
    const result = await run(
      "pixiv",
      () => kind === "bookmarks"
        ? NyaApi.syncPixivBookmarks(retryTarget ?? pixivUid.trim(), options)
        : NyaApi.syncPixivUser(retryTarget ?? pixivUid.trim(), options),
      describeResponse,
    );
    if (result) {
      setRebuildResult(JSON.stringify(result, null, 2));
      qc.invalidateQueries({ queryKey: ["search"] });
      await refreshPixivLogs(false);
      await refreshOperations(false);
    }
  }

  async function syncMisskey(retryTarget?: string) {
    const result = await run(
      "misskey",
      () => NyaApi.syncMisskeyUser((retryTarget || misskey.target).trim(), misskey.buildOptions()),
      (response) => misskey.dryRun
        ? t("admin.page.dryRunDone", { count: response.preview?.length ?? 0 })
        : response.status === "queued"
          ? t("admin.page.queued", { id: response.sync_job_id ?? "queued" })
          : t("admin.page.syncDone", { files: response.sync.length, jobs: response.jobs?.length ?? 0 })
    );
    if (result) {
      setRebuildResult(JSON.stringify(result, null, 2));
      qc.invalidateQueries({ queryKey: ["search"] });
      qc.invalidateQueries({ queryKey: ["posts"] });
      await refreshMisskeyLogs(false);
    }
  }

  async function syncX() {
    const result = await run(
      "x",
      () => x.mode === "user"
        ? NyaApi.syncXUser(x.target.trim(), x.buildOptions())
        : NyaApi.syncXPosts([x.targets], x.buildOptions()),
      (response) => x.dryRun
        ? t("admin.page.dryRunDone", { count: response.preview?.length ?? 0 })
        : response.status === "queued"
          ? t("admin.page.queued", { id: response.sync_job_id ?? "queued" })
          : t("admin.page.syncDone", { files: response.sync.length, jobs: response.jobs?.length ?? 0 })
    );
    if (result) {
      setRebuildResult(JSON.stringify(result, null, 2));
      qc.invalidateQueries({ queryKey: ["search"] });
      qc.invalidateQueries({ queryKey: ["posts"] });
      await refreshXLogs(false);
    }
  }

  async function retryXFailed(targets: string[]) {
    if (targets.length === 0) return;
    const result = await run(
      "x",
      () => NyaApi.syncXPosts(targets, { ...x.buildOptions(), dry_run: false }),
      (response) => response.status === "queued"
        ? t("admin.page.queued", { id: response.sync_job_id ?? "queued" })
        : t("admin.page.syncDone", { files: response.sync.length, jobs: response.jobs?.length ?? 0 })
    );
    if (result) {
      qc.invalidateQueries({ queryKey: ["search"] });
      qc.invalidateQueries({ queryKey: ["posts"] });
      await refreshXLogs(false);
    }
  }

  async function retryFanboxFailed(targets: string[]) {
    if (targets.length === 0) return;
    const result = await run(
      "fanbox",
      () => NyaApi.syncFanboxPosts(targets, { ...fanbox.buildOptions(), dry_run: false }),
      (response) => response.status === "queued"
        ? t("admin.page.queued", { id: response.sync_job_id ?? "queued" })
        : t("admin.page.syncDone", { files: response.sync.length, jobs: response.jobs?.length ?? 0 })
    );
    if (result) {
      qc.invalidateQueries({ queryKey: ["search"] });
      qc.invalidateQueries({ queryKey: ["posts"] });
      await refreshFanboxLogs(false);
    }
  }

  async function syncFanbox() {
    const result = await run(
      "fanbox",
      () => fanbox.mode === "creator"
        ? NyaApi.syncFanboxCreator(fanbox.target.trim(), fanbox.buildOptions())
        : NyaApi.syncFanboxPosts([fanbox.targets], fanbox.buildOptions()),
      (response) => fanbox.dryRun
        ? t("admin.page.dryRunDone", { count: response.preview?.length ?? 0 })
        : response.status === "queued"
          ? t("admin.page.queued", { id: response.sync_job_id ?? "queued" })
          : t("admin.page.syncDone", { files: response.sync.length, jobs: response.jobs?.length ?? 0 })
    );
    if (result) {
      setRebuildResult(JSON.stringify(result, null, 2));
      qc.invalidateQueries({ queryKey: ["search"] });
      qc.invalidateQueries({ queryKey: ["posts"] });
      await refreshFanboxLogs(false);
    }
  }

  /** Sync-center dispatcher: one target at a time, using each platform section's remembered options. */
  async function dispatchSyncTarget(target: SyncTarget): Promise<string> {
    const describe = (response: { status?: string; sync_job_id?: string | null; sync?: unknown[]; jobs?: unknown[]; preview?: unknown[] | null }, dryRun: boolean) =>
      dryRun
        ? t("admin.page.dryRunDone", { count: response.preview?.length ?? 0 })
        : response.status === "queued"
          ? t("admin.page.queued", { id: response.sync_job_id ?? "queued" })
          : t("admin.page.syncDone", { files: response.sync?.length ?? 0, jobs: response.jobs?.length ?? 0 });
    if (target.platform === "pixiv") {
      const options = buildPixivOptions(target.kind === "user" ? "user" : "pid");
      const response = target.kind === "user" ? await NyaApi.syncPixivUser(target.value, options) : await NyaApi.syncPixivPid(target.value, options);
      return describe(response, Boolean(options.dry_run));
    }
    if (target.platform === "x") {
      const options = x.buildOptions();
      const response = target.kind === "user" ? await NyaApi.syncXUser(target.value, options) : await NyaApi.syncXPosts([target.value], options);
      return describe(response, Boolean(options.dry_run));
    }
    if (target.platform === "fanbox") {
      const options = fanbox.buildOptions();
      const response = target.kind === "creator" ? await NyaApi.syncFanboxCreator(target.value, options) : await NyaApi.syncFanboxPosts([target.value], options);
      return describe(response, Boolean(options.dry_run));
    }
    if (target.platform === "misskey" && target.kind === "user") {
      const options = { ...misskey.buildOptions(), host: target.host || misskey.buildOptions().host };
      const response = await NyaApi.syncMisskeyUser(target.value, options);
      return describe(response, Boolean(options.dry_run));
    }
    throw new Error(t("admin.syncCenter.unsupportedKind"));
  }

  async function afterSyncCenterRun() {
    qc.invalidateQueries({ queryKey: ["search"] });
    qc.invalidateQueries({ queryKey: ["posts"] });
    await Promise.all([
      canPixivSync ? refreshPixivLogs(false) : null,
      canMisskeySync ? refreshMisskeyLogs(false) : null,
      canXSync ? refreshXLogs(false) : null,
      canFanboxSync ? refreshFanboxLogs(false) : null,
      refreshOperations(false),
    ]);
  }

  return (
    <div className="container max-w-[54rem] space-y-6 py-10">
      <header className="flex items-center gap-3">
        <span className="grid h-10 w-10 place-items-center rounded-lg bg-primary text-primary-foreground">
          <Database className="h-5 w-5" />
        </span>
        <div>
          <h1 className="text-xl font-semibold">{t("admin.page.title", { section: sectionLabel })}</h1>
          <p className="text-xs text-muted-foreground">
            {sectionDescription}
          </p>
        </div>
      </header>

      <div className="space-y-6">
        {activeSection === "dashboard" && (
          <AdminDashboard role={me?.role ?? "guest"} sections={allowedSections} />
        )}

        {activeSection === "sync" && (
          <AdminSyncCenterPanel
            dispatch={dispatchSyncTarget}
            enabledPlatforms={{ pixiv: canPixivSync, x: canXSync, fanbox: canFanboxSync, misskey: canMisskeySync }}
            onFinished={afterSyncCenterRun}
            previewOptions={buildPixivOptions("pid")}
          />
        )}
        {activeSection === "pixiv" && canPixivSync && (
          <AdminPixivPanel
            isAdmin={isAdmin}
            username={me?.username}
            busy={busy}
            pixivConfig={pixivConfig}
            pixivAuthMode={pixivAuthMode}
            onPixivAuthModeChange={setPixivAuthMode}
            pixivVisibleSession={pixivVisibleSession}
            pixivVisibleLoginDisabledReason={pixivVisibleLoginDisabledReason}
            onStartVisiblePixivLogin={startVisiblePixivLogin}
            pixivRefreshToken={pixivRefreshToken}
            onPixivRefreshTokenChange={setPixivRefreshToken}
            pixivSavedTokenId={pixivSavedTokenId}
            onPixivSavedTokenIdChange={setPixivSavedTokenId}
            pixivTokenLabel={pixivTokenLabel}
            onPixivTokenLabelChange={setPixivTokenLabel}
            pixivSavedTokens={pixivSavedTokens}
            pixivTokenDrafts={pixivTokenDrafts}
            onPixivTokenDraftsChange={setPixivTokenDrafts}
            onSaveCurrentPixivToken={saveCurrentPixivToken}
            onUpdatePixivTokenLabel={updatePixivTokenLabel}
            onRevokePixivSavedToken={revokePixivSavedToken}
            pixivOAuthCallback={pixivOAuthCallback}
            onPixivOAuthCallbackChange={setPixivOAuthCallback}
            pixivOAuthVerifier={pixivOAuthVerifier}
            pixivOAuthUrl={pixivOAuthUrl}
            pixivOAuthInputKind={pixivOAuthInputKind}
            pixivOAuthOpenInputUrl={pixivOAuthOpenInputUrl}
            pixivOAuthStartUrl={pixivOAuthStartUrl}
            pixivOAuthHintText={pixivOAuthHintText}
            onStartPixivOAuth={startPixivOAuth}
            onExchangePixivOAuth={exchangePixivOAuth}
            onCopyPixivStartUrl={(url) => {
              void navigator.clipboard.writeText(url);
              toast.success(t("admin.page.copiedStartUrl"));
            }}
            pixivCookie={pixivCookie}
            onPixivCookieChange={setPixivCookie}
            pixivSavedCookieId={pixivSavedCookieId}
            onPixivSavedCookieIdChange={setPixivSavedCookieId}
            pixivCookieLabel={pixivCookieLabel}
            onPixivCookieLabelChange={setPixivCookieLabel}
            pixivSavedCookies={pixivSavedCookies}
            pixivCookieDrafts={pixivCookieDrafts}
            onPixivCookieDraftsChange={setPixivCookieDrafts}
            onSaveCurrentPixivCookie={saveCurrentPixivCookie}
            onUpdatePixivCookieLabel={updatePixivCookieLabel}
            onRevokePixivSavedCookie={revokePixivSavedCookie}
            pixivMode={pixivMode}
            onPixivModeChange={setPixivMode}
            pid={pid}
            onPidChange={setPid}
            pixivUid={pixivUid}
            onPixivUidChange={setPixivUid}
            pixivLimit={pixivLimit}
            onPixivLimitChange={setPixivLimit}
            pixivSourceMode={pixivSourceMode}
            onPixivSourceModeChange={setPixivSourceMode}
            pixivRestrict={pixivRestrict}
            onPixivRestrictChange={setPixivRestrict}
            pixivRebuildDb={pixivRebuildDb}
            onPixivRebuildDbChange={setPixivRebuildDb}
            pixivGenerateCache={pixivGenerateCache}
            onPixivGenerateCacheChange={setPixivGenerateCache}
            pixivDryRun={pixivDryRun}
            onPixivDryRunChange={setPixivDryRun}
            pixivPublicFirst={pixivPublicFirst}
            onPixivPublicFirstChange={setPixivPublicFirst}
            pixivMakePublic={pixivMakePublic}
            onPixivMakePublicChange={setPixivMakePublic}
            pixivDelay={pixivDelay}
            onPixivDelayChange={setPixivDelay}
            pixivConcurrency={pixivConcurrency}
            onPixivConcurrencyChange={setPixivConcurrency}
            pixivStorageStrategy={pixivStorageStrategy}
            onPixivStorageStrategyChange={setPixivStorageStrategy}
            pixivMaxRetries={pixivMaxRetries}
            onPixivMaxRetriesChange={setPixivMaxRetries}
            pixivRetryBase={pixivRetryBase}
            onPixivRetryBaseChange={setPixivRetryBase}
            pixivRetryMax={pixivRetryMax}
            onPixivRetryMaxChange={setPixivRetryMax}
            onSyncPixiv={() => syncPixiv()}
            pixivLogs={pixivLogs}
            pixivPollingMode={pixivPollingMode}
            pixivLastUpdatedAt={pixivLastUpdatedAt}
            onRefreshPixivLogs={() => run("pixiv-log-refresh", () => refreshPixivLogs(), () => t("admin.page.pixivLogsRefreshed"))}
            onSyncBulkAction={(action, keys) => syncBulkAction(action, keys, refreshPixivLogs)}
            pixivTargetResults={pixivTargetResults}
            onRetryPixiv={(target, kind) => syncPixiv(target, kind)}
          />
        )}

        {activeSection === "misskey" && canMisskeySync && (
          <AdminMisskeyPanel
            busy={busy}
            config={misskey.config}
            target={misskey.target}
            onTargetChange={misskey.setTarget}
            host={misskey.host}
            onHostChange={misskey.setHost}
            limit={misskey.limit}
            onLimitChange={misskey.setLimit}
            pageSize={misskey.pageSize}
            onPageSizeChange={misskey.setPageSize}
            maxPages={misskey.maxPages}
            onMaxPagesChange={misskey.setMaxPages}
            delay={misskey.delay}
            onDelayChange={misskey.setDelay}
            downloadConcurrency={misskey.downloadConcurrency}
            onDownloadConcurrencyChange={misskey.setDownloadConcurrency}
            storageStrategy={misskey.storageStrategy}
            onStorageStrategyChange={misskey.setStorageStrategy}
            includeReplies={misskey.includeReplies}
            onIncludeRepliesChange={misskey.setIncludeReplies}
            backfill={misskey.backfill}
            onBackfillChange={misskey.setBackfill}
            downloadMedia={misskey.downloadMedia}
            onDownloadMediaChange={misskey.setDownloadMedia}
            rebuildDb={misskey.rebuildDb}
            onRebuildDbChange={misskey.setRebuildDb}
            generateCache={misskey.generateCache}
            onGenerateCacheChange={misskey.setGenerateCache}
            makePublic={misskey.makePublic}
            onMakePublicChange={misskey.setMakePublic}
            dryRun={misskey.dryRun}
            onDryRunChange={misskey.setDryRun}
            tokenDraft={misskey.tokenDraft}
            onTokenDraftChange={misskey.setTokenDraft}
            tokenLabel={misskey.tokenLabel}
            onTokenLabelChange={misskey.setTokenLabel}
            savedTokenId={misskey.savedTokenId}
            onSavedTokenIdChange={misskey.setSavedTokenId}
            savedTokens={misskey.savedTokens}
            tokenLabelDrafts={misskey.tokenLabelDrafts}
            onTokenLabelDraftsChange={misskey.setTokenLabelDrafts}
            onSaveToken={misskey.saveCurrentToken}
            onUpdateTokenLabel={misskey.updateTokenLabel}
            onRevokeToken={misskey.revokeToken}
            onSync={() => syncMisskey()}
            logs={misskeyLogs}
            pollingMode={misskeyPollingMode}
            lastUpdatedAt={misskeyLastUpdatedAt}
            onRefreshLogs={() => run("misskey-log-refresh", () => refreshMisskeyLogs(), () => t("admin.misskey.logsRefreshed"))}
            onBulkAction={(action, keys) => syncBulkAction(action, keys, refreshMisskeyLogs)}
            onRetryMisskey={(target) => syncMisskey(target)}
          />
        )}

        {activeSection === "x" && canXSync && (
          <AdminXPanel
            busy={busy}
            config={x.config}
            mode={x.mode}
            onModeChange={x.setMode}
            target={x.target}
            onTargetChange={x.setTarget}
            targets={x.targets}
            onTargetsChange={x.setTargets}
            limit={x.limit}
            onLimitChange={x.setLimit}
            pageSize={x.pageSize}
            onPageSizeChange={x.setPageSize}
            maxPages={x.maxPages}
            onMaxPagesChange={x.setMaxPages}
            delay={x.delay}
            onDelayChange={x.setDelay}
            downloadConcurrency={x.downloadConcurrency}
            onDownloadConcurrencyChange={x.setDownloadConcurrency}
            storageStrategy={x.storageStrategy}
            onStorageStrategyChange={x.setStorageStrategy}
            includeReplies={x.includeReplies}
            onIncludeRepliesChange={x.setIncludeReplies}
            mediaOnly={x.mediaOnly}
            onMediaOnlyChange={x.setMediaOnly}
            backfill={x.backfill}
            onBackfillChange={x.setBackfill}
            downloadMedia={x.downloadMedia}
            onDownloadMediaChange={x.setDownloadMedia}
            rebuildDb={x.rebuildDb}
            onRebuildDbChange={x.setRebuildDb}
            generateCache={x.generateCache}
            onGenerateCacheChange={x.setGenerateCache}
            makePublic={x.makePublic}
            onMakePublicChange={x.setMakePublic}
            dryRun={x.dryRun}
            onDryRunChange={x.setDryRun}
            tokenDraft={x.tokenDraft}
            onTokenDraftChange={x.setTokenDraft}
            ct0Draft={x.ct0Draft}
            onCt0DraftChange={x.setCt0Draft}
            tokenLabel={x.tokenLabel}
            onTokenLabelChange={x.setTokenLabel}
            savedTokenId={x.savedTokenId}
            onSavedTokenIdChange={x.setSavedTokenId}
            savedTokens={x.savedTokens}
            tokenLabelDrafts={x.tokenLabelDrafts}
            onTokenLabelDraftsChange={x.setTokenLabelDrafts}
            onSaveToken={x.saveCurrentToken}
            onUpdateTokenLabel={x.updateTokenLabel}
            onRevokeToken={x.revokeToken}
            onSync={syncX}
            onRetryFailed={retryXFailed}
            logs={xLogs}
            pollingMode={xPollingMode}
            lastUpdatedAt={xLastUpdatedAt}
            onRefreshLogs={() => run("x-log-refresh", () => refreshXLogs(), () => t("admin.x.logsRefreshed"))}
            onBulkAction={(action, keys) => syncBulkAction(action, keys, refreshXLogs)}
          />
        )}

        {activeSection === "fanbox" && canFanboxSync && (
          <AdminFanboxPanel
            busy={busy}
            config={fanbox.config}
            mode={fanbox.mode}
            onModeChange={fanbox.setMode}
            target={fanbox.target}
            onTargetChange={fanbox.setTarget}
            targets={fanbox.targets}
            onTargetsChange={fanbox.setTargets}
            limit={fanbox.limit}
            onLimitChange={fanbox.setLimit}
            pageSize={fanbox.pageSize}
            onPageSizeChange={fanbox.setPageSize}
            maxPages={fanbox.maxPages}
            onMaxPagesChange={fanbox.setMaxPages}
            delay={fanbox.delay}
            onDelayChange={fanbox.setDelay}
            downloadConcurrency={fanbox.downloadConcurrency}
            onDownloadConcurrencyChange={fanbox.setDownloadConcurrency}
            storageStrategy={fanbox.storageStrategy}
            onStorageStrategyChange={fanbox.setStorageStrategy}
            backfill={fanbox.backfill}
            onBackfillChange={fanbox.setBackfill}
            downloadMedia={fanbox.downloadMedia}
            onDownloadMediaChange={fanbox.setDownloadMedia}
            downloadFiles={fanbox.downloadFiles}
            onDownloadFilesChange={fanbox.setDownloadFiles}
            rebuildDb={fanbox.rebuildDb}
            onRebuildDbChange={fanbox.setRebuildDb}
            generateCache={fanbox.generateCache}
            onGenerateCacheChange={fanbox.setGenerateCache}
            dryRun={fanbox.dryRun}
            onDryRunChange={fanbox.setDryRun}
            sessionDraft={fanbox.sessionDraft}
            onSessionDraftChange={fanbox.setSessionDraft}
            sessionLabel={fanbox.sessionLabel}
            onSessionLabelChange={fanbox.setSessionLabel}
            savedSessionId={fanbox.savedSessionId}
            onSavedSessionIdChange={fanbox.setSavedSessionId}
            savedSessions={fanbox.savedSessions}
            sessionLabelDrafts={fanbox.sessionLabelDrafts}
            onSessionLabelDraftsChange={fanbox.setSessionLabelDrafts}
            pixivCookieDraft={fanbox.pixivCookieDraft}
            onPixivCookieDraftChange={fanbox.setPixivCookieDraft}
            onSaveSession={fanbox.saveCurrentSession}
            onLoginWithPixivCookie={fanbox.loginWithPixivCookie}
            onUpdateSessionLabel={fanbox.updateSessionLabel}
            onRevokeSession={fanbox.revokeSession}
            onSync={syncFanbox}
            onRetryFailed={retryFanboxFailed}
            logs={fanboxLogs}
            pollingMode={fanboxPollingMode}
            lastUpdatedAt={fanboxLastUpdatedAt}
            onRefreshLogs={() => run("fanbox-log-refresh", () => refreshFanboxLogs(), () => t("admin.fanbox.logsRefreshed"))}
            onBulkAction={(action, keys) => syncBulkAction(action, keys, refreshFanboxLogs)}
          />
        )}

        <main className="space-y-6">
        {activeSection === "operations" && canAccessAdminSection(me?.role, "operations") && (
          <AdminOperationsPanel
            isAdmin={isAdmin}
            busy={busy}
            error={opsError}
            pollingMode={opsPollingMode}
            lastUpdatedAt={opsLastUpdatedAt}
            transcodeJobs={transcodeJobs}
            uploadHistory={uploadHistory}
            uploadLogs={uploadLogs}
            onRefresh={() => run("ops-refresh", () => refreshOperations(), () => t("admin.page.opsRefreshed"))}
            onStartTranscode={startTranscode}
            onRetryTranscodeBatch={retryTranscodeBatch}
            onCancelAllTranscode={cancelAllTranscode}
          />
        )}

      {activeSection === "dashboard" && !isAdmin && (
        <div className="rounded-lg border border-border bg-muted/40 p-4 text-sm text-muted-foreground">
          {t("admin.dashboard.hiddenForRole", { role: me?.role ?? "unknown" })}
        </div>
      )}

      {isAdmin && (
        <>
          {activeSection === "access" && <AdminAccessPanel />}

          {activeSection === "migration" && <AdminMigrationPanel />}
          {activeSection === "plugins" && <AdminPluginsPanel />}

          {activeSection === "security" && (
          <>
          <AdminSecurityPanel
            busy={busy}
            securityDraft={securityDraft}
            users={users}
            accessLogs={accessLogs}
            accessLogFilter={accessLogFilter}
            onAccessLogFilterChange={setAccessLogFilter}
            accessLogAsset={accessLogAsset}
            onAccessLogAssetChange={setAccessLogAsset}
            accessLogUser={accessLogUser}
            onAccessLogUserChange={setAccessLogUser}
            accessLogType={accessLogType}
            onAccessLogTypeChange={setAccessLogType}
            accessLogAfter={accessLogAfter}
            onAccessLogAfterChange={setAccessLogAfter}
            accessLogBefore={accessLogBefore}
            onAccessLogBeforeChange={setAccessLogBefore}
            roleLimitTarget={roleLimitTarget}
            onRoleLimitTargetChange={setRoleLimitTarget}
            userLimitTarget={userLimitTarget}
            onUserLimitTargetChange={setUserLimitTarget}
            onRefreshSecurity={() => run("security-refresh", loadSecurity, () => t("admin.page.securityRefreshed"))}
            onSaveSecurity={saveSecurity}
            onRefreshAccessLogs={() => run("access-log-refresh", loadSecurity, () => t("admin.page.accessLogsRefreshed"))}
            onPatchSecurity={patchSecurity}
            onPatchRoleLimit={patchRoleLimit}
            onPatchUserLimit={patchUserLimit}
          />
          <AdminRegistrationPanel />
          </>
          )}

          {activeSection === "maintenance" && (
          <AdminMaintenancePanel
            busy={busy}
            rebuildResult={rebuildResult}
            isDeveloper={isDeveloper}
            configResponse={configResponse}
            configDraft={configDraft}
            onConfigDraftChange={setConfigDraft}
            onRefreshConfig={() => confirmDiscardConfig()
              ? run("developer-config-refresh", loadDeveloperConfig, () => t("admin.page.cloudStorageRefreshed"))
              : null}
            onSaveConfig={saveDeveloperConfig}
            onRebuild={() =>
              run("rebuild", () => NyaApi.rebuild(false), (r) =>
                t("admin.page.rebuildDone", { assets: r.assets, tags: r.tags, duplicates: r.duplicates })
              ).then((r) => r && setRebuildResult(JSON.stringify(r, null, 2)))
            }
            onRebuildWithCache={() =>
              run("rebuild-cache", () => NyaApi.rebuild(true), (r) =>
                t("admin.page.rebuildCacheDone", { assets: r.assets })
              ).then((r) => r && setRebuildResult(JSON.stringify(r, null, 2)))
            }
            onGenerateMedia={() => run("media", () => NyaApi.generateMedia(), () => t("admin.page.mediaGenerated"))}
          />
          )}

          {activeSection === "tags" && (
          <AdminTagsPanel
            busy={busy}
            filteredTags={filteredTags}
            tagFilter={tagFilter}
            onTagFilterChange={setTagFilter}
            aliasDrafts={aliasDrafts}
            onAliasDraftsChange={setAliasDrafts}
            implicationDrafts={implicationDrafts}
            onImplicationDraftsChange={setImplicationDrafts}
            summaryPath={summaryPath}
            onRefreshTags={() => run("tag-refresh", loadTags, () => t("admin.page.tagsRefreshed"))}
            onExportTagSummary={exportTagSummary}
            onSaveAliases={saveAliases}
            onSaveImplications={saveImplications}
          />
          )}

          {activeSection === "developer" && isDeveloper && (
          <AdminDeveloperPanel
            busy={busy}
            configResponse={configResponse}
            configDraft={configDraft}
            onConfigDraftChange={setConfigDraft}
            onRefreshConfig={() => confirmDiscardConfig()
              ? run("developer-config-refresh", loadDeveloperConfig, () => t("admin.page.configRefreshed"))
              : null}
            onSaveConfig={saveDeveloperConfig}
            consoleStatus={consoleStatus}
            onRefreshConsole={() => run("developer-console-refresh", loadDeveloperConsole, () => t("admin.page.consoleRefreshed"))}
            users={users}
            passwordDraft={consolePasswordDraft}
            onPasswordDraftChange={setConsolePasswordDraft}
            onResetPassword={resetConsolePassword}
          />
          )}

        </>
      )}

      {activeSection === "accounts" && (
        <AdminAccountsPanel
          isAdmin={isAdmin}
          isDeveloper={isDeveloper}
          currentUsername={me?.username ?? ""}
          busy={busy}
          newUser={newUser}
          onNewUserChange={setNewUser}
          onCreateUser={createUser}
          tokenTarget={tokenTarget}
          onTokenTargetChange={setTokenTarget}
          tokenLabel={tokenLabel}
          onTokenLabelChange={setTokenLabel}
          tokenScopes={tokenScopes}
          onTokenScopesChange={setTokenScopes}
          onUpdateTokenScopes={updateTokenScopes}
          issuedToken={issuedToken}
          apiTokens={apiTokens}
          onLoadTokens={loadUserTokens}
          onIssueToken={issueTokenForTarget}
          onRevokeToken={revokeUserToken}
          passwordDraft={passwordDraft}
          onPasswordDraftChange={setPasswordDraft}
          users={users}
          userPasswordDrafts={userPasswordDrafts}
          onUserPasswordDraftsChange={setUserPasswordDrafts}
          onChangePassword={changePassword}
          onResetUserPassword={resetUserPassword}
        />
      )}
        </main>
      </div>
    </div>
  );
}

function AdminDashboard({ role, sections }: { role: Role; sections: AdminSection[] }) {
  const { t } = useI18n();
  const entries = sections.filter((section) => section !== "dashboard");

  return (
    <section className="space-y-4 rounded-lg border border-border bg-card p-6 shadow-sm">
      <div>
        <h2 className="text-sm font-medium">{t("admin.dashboard.title")}</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("admin.dashboard.currentRole", { role })}
        </p>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        {entries.map((section) => {
          const Icon = ADMIN_SECTION_ICONS[section];
          return (
            <Link
              key={section}
              href={getAdminSectionHref(section)}
              className="group flex min-h-24 items-start gap-3 rounded-md border border-border bg-background p-4 text-sm transition-colors hover:border-primary/40 hover:bg-muted/40"
            >
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-primary/10 text-primary">
                <Icon className="h-4 w-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{t(`admin.sections.${section}`)}</span>
                <span className="mt-1 block text-xs leading-5 text-muted-foreground">
                  {t(`admin.sections.descriptions.${section}`)}
                </span>
              </span>
              <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
            </Link>
          );
        })}
      </div>
    </section>
  );
}
