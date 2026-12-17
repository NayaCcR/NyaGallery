import type {
  APIToken,
  AccessLogItem,
  Album,
  AlbumDetail,
  AlbumShareLinkItem,
  AlbumShareResolved,
  AssetComment,
  AssetListResult,
  AssetMediaType,
  AssetView,
  AuditLogItem,
  AuthMeResponse,
  BulkAssetResult,
  CanonicalTag,
  EntityItem,
  FFmpegStatus,
  GalleryPost,
  ImportJob,
  ImportJobConfig,
  InviteCodeItem,
  LibraryStats,
  LikeSummary,
  NaturalQueryPlan,
  NotificationItem,
  PluginPreviewResponse,
  PluginRuntimeInfo,
  PluginScrapeOutcome,
  PluginSyncLog,
  PluginView,
  PostListResult,
  PythonProbeResult,
  RebuildReport,
  SecurityPolicy,
  SecurityState,
  SensitiveCount,
  SetupStatus,
  ShareGroup,
  ShareGroupDetail,
  ShareGroupInvite,
  ShareLinkItem,
  ShareLinkResolved,
  ShortLinkItem,
  SiteConfig,
  StorageStrategyConfig,
  TagCategory,
  TagStatItem,
  TextContentView,
  TimelineResult,
  TimelineView,
  TranscodeJob,
  User,
  UserAdminItem,
  UserPreferences,
  UVBootstrapResult,
  VerifyReport,
  VirtualFolder,
  WatchDir,
  WatchScanReport,
} from "@/lib/types";

export class ApiError extends Error {
  status: number;
  payload?: Record<string, unknown>;
  constructor(status: number, message: string, payload?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.payload = payload;
  }
}

function readCSRFCookie(): string {
  if (typeof document === "undefined") return "";
  const match = document.cookie.match(/(?:^|;\s*)nyagallery_csrf=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const method = (init.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    const csrf = readCSRFCookie();
    if (csrf && !headers.has("X-CSRF-Token")) {
      headers.set("X-CSRF-Token", csrf);
    }
    if (init.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
  }
  const resp = await fetch(path, {
    ...init,
    credentials: "include",
    headers,
  });
  const text = await resp.text();
  let parsed: { data?: T; error?: string } & Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as { data?: T; error?: string } & Record<string, unknown>;
    } catch {
      if (!resp.ok) {
        throw new ApiError(resp.status, text);
      }
    }
  }
  if (!resp.ok) {
    throw new ApiError(resp.status, parsed.error || `HTTP ${resp.status}`, parsed);
  }
  return parsed.data as T;
}

export function hasPermission(user: User | null | undefined, perm?: string): boolean {
  if (!perm) return true;
  if (!user) return perm === "view";
  return user.permissions.includes(perm);
}

function buildParams(record: Record<string, string | number | boolean | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, val] of Object.entries(record)) {
    if (val === undefined || val === "") continue;
    params.set(key, String(val));
  }
  const str = params.toString();
  return str ? `?${str}` : "";
}

export const api = {
  // Setup
  setupStatus: () => request<SetupStatus>("/api/v1/setup/status"),
  setupTest: (payload: Record<string, unknown>) =>
    request<{ status: string; driver: string }>("/api/v1/setup/test", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  setupTestRedis: (payload: Record<string, unknown>) =>
    request<{ status: string }>("/api/v1/setup/test-redis", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  setupTestPython: (python_path: string) =>
    request<PythonProbeResult>("/api/v1/setup/test-python", {
      method: "POST",
      body: JSON.stringify({ python_path }),
    }),
  setupBootstrapUV: (payload: {
    storage_root?: string;
    mirror_url?: string;
    prepare_shared_env?: boolean;
    force_download?: boolean;
  }) =>
    request<{ result: UVBootstrapResult; runtime: PluginRuntimeInfo }>("/api/v1/setup/bootstrap-uv", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  setupApply: (payload: Record<string, unknown>) =>
    request<{
      status: string;
      database_driver: string;
      master_username: string;
      master_password: string;
      admin_username: string;
      must_change_password: boolean;
      storage_root?: string;
    }>("/api/v1/setup/apply", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // Auth
  me: () => request<AuthMeResponse>("/api/v1/auth/me"),
  login: (username: string, password: string) =>
    request<{ user: User; csrf_token: string }>("/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    }),
  register: (username: string, password: string, invite_code?: string) =>
    request<{ user: User; csrf_token: string }>("/api/v1/auth/register", {
      method: "POST",
      body: JSON.stringify({ username, password, invite_code }),
    }),
  logout: () => request<{ status: string }>("/api/v1/auth/logout", { method: "POST" }),
  updatePreferences: (prefs: UserPreferences) =>
    request<UserPreferences>("/api/v1/auth/preferences", {
      method: "PATCH",
      body: JSON.stringify(prefs),
    }),
  listTokens: () => request<APIToken[]>("/api/v1/auth/tokens"),
  createToken: (name: string, scopes: string[], expire_days?: number) =>
    request<{ token: string; meta: APIToken }>("/api/v1/auth/tokens", {
      method: "POST",
      body: JSON.stringify({ name, scopes, expire_days }),
    }),
  revokeToken: (id: string) =>
    request<{ status: string }>(`/api/v1/auth/tokens/${encodeURIComponent(id)}`, { method: "DELETE" }),

  // Assets & Search & Timeline
  listAssets: (params: {
    q?: string;
    source?: string;
    media_type?: AssetMediaType;
    rating?: string;
    artist?: string;
    sort_by?: string;
    sort_order?: "asc" | "desc";
    after?: string;
    before?: string;
    time_field?: string;
    include_deleted?: boolean;
    only_deleted?: boolean;
    exclude_ai?: boolean;
    limit?: number;
    offset?: number;
  }) => request<AssetListResult>(`/api/v1/assets${buildParams(params)}`),

  naturalQuery: (q: string) => request<NaturalQueryPlan>(`/api/v1/search/natural${buildParams({ q })}`),

  randomAssets: (count = 12, q?: string, media_type?: AssetMediaType) =>
    request<{ items: AssetView[] }>(`/api/v1/assets/random${buildParams({ count, q, media_type })}`),

  getAsset: (key: string) => request<AssetView>(`/api/v1/assets/${encodeURIComponent(key)}`),

  createTextAsset: (payload: {
    title?: string;
    content: string;
    format?: "markdown" | "plain" | "json" | "yaml" | "toml";
    filename?: string;
    artist_id?: string;
    artist_name?: string;
    age_rating?: string;
    visibility?: string;
    is_ai_generated?: boolean;
    canonical_tags?: string[];
    storage_strategy?: string;
    duplicate_policy?: string;
  }) =>
    request<AssetView>("/api/v1/assets/text", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getAssetText: (key: string) =>
    request<TextContentView>(`/api/v1/assets/${encodeURIComponent(key)}/text`),

  updateAssetText: (
    key: string,
    payload: {
      content: string;
      title?: string;
      format?: "markdown" | "plain" | "json" | "yaml" | "toml";
    }
  ) =>
    request<AssetView>(`/api/v1/assets/${encodeURIComponent(key)}/text`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),

  patchAsset: (
    key: string,
    patch: {
      title?: string;
      artist_id?: string;
      artist_name?: string;
      age_rating?: string;
      visibility?: string;
      is_ai_generated?: boolean;
      canonical_tags?: string[];
      source_tags?: string[];
      description?: string;
      reset_description?: boolean;
    }
  ) =>
    request<AssetView>(`/api/v1/assets/${encodeURIComponent(key)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  deleteAsset: (key: string) =>
    request<AssetView>(`/api/v1/assets/${encodeURIComponent(key)}`, { method: "DELETE" }),

  restoreAsset: (key: string) =>
    request<AssetView>(`/api/v1/assets/${encodeURIComponent(key)}/restore`, { method: "POST" }),

  uploadAsset: (form: FormData) =>
    request<AssetView>("/api/v1/assets/upload", {
      method: "POST",
      body: form,
    }),

  uploadURL: (payload: {
    url: string;
    title?: string;
    artist_name?: string;
    age_rating?: string;
    visibility?: string;
    is_ai_generated?: boolean;
    canonical_tags?: string[];
    storage_strategy?: string;
    duplicate_policy?: string;
  }) =>
    request<AssetView>("/api/v1/assets/upload-url", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // Phase 2: Storage, Transcode, Watch
  listStorageStrategies: () => request<StorageStrategyConfig[]>("/api/v1/storage/strategies"),
  upsertStorageStrategy: (cfg: StorageStrategyConfig) =>
    request<StorageStrategyConfig>("/api/v1/storage/strategies", {
      method: "POST",
      body: JSON.stringify(cfg),
    }),
  testStorageStrategy: (cfg: StorageStrategyConfig) =>
    request<{ status: string }>("/api/v1/storage/strategies/test", {
      method: "POST",
      body: JSON.stringify(cfg),
    }),
  deleteStorageStrategy: (name: string) =>
    request<{ status: string }>(`/api/v1/storage/strategies/${encodeURIComponent(name)}`, {
      method: "DELETE",
    }),

  mediaStatus: () => request<FFmpegStatus>("/api/v1/media/status"),
  listTranscodeJobs: (params?: { asset_key?: string; status?: string; limit?: number }) =>
    request<TranscodeJob[]>(`/api/v1/transcode/jobs${buildParams(params || {})}`),
  triggerTranscode: (key: string, target_format: "auto" | "avif" | "webp" = "auto") =>
    request<TranscodeJob>(`/api/v1/assets/${encodeURIComponent(key)}/transcode`, {
      method: "POST",
      body: JSON.stringify({ target_format }),
    }),

  listWatchDirs: () => request<WatchDir[]>("/api/v1/watch/dirs"),
  upsertWatchDir: (payload: Partial<WatchDir>) =>
    request<WatchDir>("/api/v1/watch/dirs", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deleteWatchDir: (id: string) =>
    request<{ status: string }>(`/api/v1/watch/dirs/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  scanWatchDir: (id: string) =>
    request<WatchScanReport>(`/api/v1/watch/dirs/${encodeURIComponent(id)}/scan`, {
      method: "POST",
    }),

  // Phase 3: Multi-language Plugin Bus
  listPlugins: () => request<PluginView[]>("/api/v1/plugins"),
  pluginRuntimes: () => request<PluginRuntimeInfo>("/api/v1/plugins/runtimes"),
  bootstrapPluginUV: (payload: {
    mirror_url?: string;
    prepare_shared_env?: boolean;
    force_download?: boolean;
  }) =>
    request<{ result: UVBootstrapResult; runtime: PluginRuntimeInfo }>("/api/v1/plugins/runtimes/bootstrap-uv", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  testPluginPython: (python_path: string) =>
    request<PythonProbeResult>("/api/v1/plugins/runtimes/test-python", {
      method: "POST",
      body: JSON.stringify({ python_path }),
    }),
  updatePluginRuntimeConfig: (payload: {
    python_path: string;
    uv_path: string;
    auto_bootstrap_uv: boolean;
  }) =>
    request<PluginRuntimeInfo>("/api/v1/plugins/runtimes/config", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  scanPlugins: () => request<PluginView[]>("/api/v1/plugins/scan", { method: "POST" }),
  enablePlugin: (id: string) =>
    request<PluginView>(`/api/v1/plugins/${encodeURIComponent(id)}/enable`, { method: "POST" }),
  disablePlugin: (id: string, force = false) =>
    request<PluginView>(`/api/v1/plugins/${encodeURIComponent(id)}/disable${force ? "?force=true" : ""}`, {
      method: "POST",
    }),
  savePluginConfig: (id: string, config: Record<string, unknown>) =>
    request<PluginView>(`/api/v1/plugins/${encodeURIComponent(id)}/config`, {
      method: "PUT",
      body: JSON.stringify(config),
    }),
  previewPluginScrape: (target: string, plugin_id?: string) =>
    request<PluginPreviewResponse>("/api/v1/plugins/preview", {
      method: "POST",
      body: JSON.stringify({ target, plugin_id }),
    }),
  runPluginScrape: (payload: {
    target: string;
    plugin_id?: string;
    storage_strategy?: string;
    visibility?: string;
    duplicate_policy?: string;
  }) =>
    request<PluginScrapeOutcome>("/api/v1/plugins/scrape", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  pluginSyncLogs: (plugin_id?: string, limit = 40) =>
    request<PluginSyncLog[]>(`/api/v1/plugins/sync-logs${buildParams({ plugin_id, limit })}`),

  timeline: (params: {
    q?: string;
    media_type?: AssetMediaType;
    time_field?: string;
    granularity?: "day" | "month" | "year";
    after?: string;
    before?: string;
    limit?: number;
    offset?: number;
  }) => request<TimelineResult>(`/api/v1/timeline${buildParams(params)}`),

  // Tags
  listTags: (category?: string) =>
    request<{ categories: TagCategory[]; tags: CanonicalTag[] }>(
      `/api/v1/tags${buildParams({ category })}`
    ),
  suggestTags: (q: string, limit = 16) =>
    request<CanonicalTag[]>(`/api/v1/tags/suggest${buildParams({ q, limit })}`),
  tagStats: (limit = 100, category?: string) =>
    request<TagStatItem[]>(`/api/v1/tags/stats${buildParams({ limit, category })}`),
  createTag: (payload: {
    name: string;
    category?: string;
    aliases?: string[];
    labels?: Record<string, string>;
    implications?: string[];
    suggestions?: string[];
    description?: string;
  }) =>
    request<CanonicalTag>("/api/v1/tags", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateTag: (
    name: string,
    payload: {
      aliases?: string[];
      labels?: Record<string, string>;
      implications?: string[];
      suggestions?: string[];
      description?: string;
    }
  ) =>
    request<CanonicalTag>(`/api/v1/tags/${encodeURIComponent(name)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  // Posts
  listPosts: (params: { source?: string; q?: string; limit?: number; offset?: number }) =>
    request<PostListResult>(`/api/v1/posts${buildParams(params)}`),
  upsertPost: (post: Partial<GalleryPost>) =>
    request<GalleryPost>("/api/v1/posts", {
      method: "POST",
      body: JSON.stringify(post),
    }),

  // Entities
  listEntities: (params?: { type?: string; q?: string }) =>
    request<EntityItem[]>(`/api/v1/entities${buildParams(params || {})}`),
  upsertEntity: (payload: {
    type: string;
    entity_id: string;
    name: string;
    metadata?: Record<string, unknown>;
  }) =>
    request<EntityItem>("/api/v1/entities", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getEntity: (id: string) => request<EntityItem>(`/api/v1/entities/${encodeURIComponent(id)}`),
  entityAssets: (id: string, limit = 40, offset = 0) =>
    request<AssetListResult>(`/api/v1/entities/${encodeURIComponent(id)}/assets${buildParams({ limit, offset })}`),
  linkEntityAssets: (id: string, asset_keys: string[]) =>
    request<{ linked: number }>(`/api/v1/entities/${encodeURIComponent(id)}/assets`, {
      method: "POST",
      body: JSON.stringify({ asset_keys }),
    }),
  unlinkEntityAsset: (id: string, key: string) =>
    request<{ status: string }>(
      `/api/v1/entities/${encodeURIComponent(id)}/assets/${encodeURIComponent(key)}`,
      { method: "DELETE" }
    ),

  // Virtual Folders
  listVirtualFolders: () => request<VirtualFolder[]>("/api/v1/virtual-folders"),
  upsertVirtualFolder: (vf: VirtualFolder) =>
    request<VirtualFolder>("/api/v1/virtual-folders", {
      method: "POST",
      body: JSON.stringify(vf),
    }),
  deleteVirtualFolder: (name: string) =>
    request<{ status: string }>(`/api/v1/virtual-folders/${encodeURIComponent(name)}`, {
      method: "DELETE",
    }),

  // Admin
  stats: () => request<LibraryStats>("/api/v1/admin/stats"),
  rebuildDB: () => request<RebuildReport>("/api/v1/admin/rebuild-db", { method: "POST" }),
  verifyArchive: (check_hash = true) =>
    request<VerifyReport>(`/api/v1/admin/verify${buildParams({ check_hash })}`, { method: "POST" }),

  // Phase 4: Site Config, Accounts, Invites, Logs & Security
  siteConfig: () => request<SiteConfig>("/api/v1/site/config"),

  adminListUsers: () => request<UserAdminItem[]>("/api/v1/admin/users"),
  adminCreateUser: (payload: {
    username: string;
    password: string;
    role: string;
    display_name?: string;
  }) =>
    request<User>("/api/v1/admin/users", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  adminUpdateUser: (
    id: string,
    patch: { role?: string; status?: string; display_name?: string; password?: string }
  ) =>
    request<UserAdminItem>(`/api/v1/admin/users/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  adminListInvites: () => request<InviteCodeItem[]>("/api/v1/admin/invites"),
  adminCreateInvite: (payload: { role: string; max_uses: number; expire_days: number }) =>
    request<{ code: string; meta: InviteCodeItem }>("/api/v1/admin/invites", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  adminRevokeInvite: (id: string) =>
    request<{ status: string }>(`/api/v1/admin/invites/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  adminAuditLogs: (params?: {
    user_id?: string;
    action?: string;
    after?: string;
    before?: string;
    limit?: number;
    offset?: number;
  }) =>
    request<{ items: AuditLogItem[]; total: number }>(
      `/api/v1/admin/audit-logs${buildParams(params || {})}`
    ),
  auditLogsCsvUrl: (params?: { user_id?: string; action?: string; limit?: number }) =>
    `/api/v1/admin/audit-logs${buildParams({ ...params, format: "csv", limit: params?.limit ?? 500 })}`,

  adminAccessLogs: (params?: {
    user_id?: string;
    asset_key?: string;
    access_type?: string;
    after?: string;
    before?: string;
    limit?: number;
    offset?: number;
  }) =>
    request<{ items: AccessLogItem[]; total: number }>(
      `/api/v1/admin/access-logs${buildParams(params || {})}`
    ),
  accessLogsCsvUrl: (params?: { asset_key?: string; access_type?: string; limit?: number }) =>
    `/api/v1/admin/access-logs${buildParams({ ...params, format: "csv", limit: params?.limit ?? 500 })}`,

  adminPruneLogs: (retention_days: number) =>
    request<{ audit_deleted: number; access_deleted: number }>("/api/v1/admin/logs/prune", {
      method: "POST",
      body: JSON.stringify({ retention_days }),
    }),

  adminGetSecurity: () => request<SecurityState>("/api/v1/admin/security"),
  adminUpdateSecurity: (policy: SecurityPolicy) =>
    request<SecurityState>("/api/v1/admin/security", {
      method: "PUT",
      body: JSON.stringify(policy),
    }),

  // Phase 5: Parity Core (Siblings, Bulk, Purge, Sensitive Count, Profile/Avatar/Password,
  // Chunked Upload, Likes, Comments, Share & Short Links, Notifications, Transcode Bulk, Tag Export)
  assetSiblings: (key: string) =>
    request<{ asset_key: string; total: number; items: AssetView[] }>(
      `/api/v1/assets/${encodeURIComponent(key)}/siblings`
    ),

  sensitiveCount: (params: {
    q?: string;
    source?: string;
    media_type?: AssetMediaType;
    rating?: string;
    artist?: string;
    after?: string;
    before?: string;
    time_field?: string;
    exclude_ai?: boolean;
  }) => request<SensitiveCount>(`/api/v1/assets/sensitive-count${buildParams(params)}`),

  bulkAssets: (payload: {
    asset_keys: string[];
    action: "visibility" | "rating" | "add_tags" | "remove_tags" | "delete" | "restore";
    visibility?: string;
    age_rating?: string;
    tags?: string[];
  }) =>
    request<BulkAssetResult>("/api/v1/assets/bulk", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  purgeAsset: (key: string) =>
    request<{ status: string; asset_key: string }>(
      `/api/v1/assets/${encodeURIComponent(key)}/purge`,
      { method: "DELETE" }
    ),

  retryTranscodeJob: (id: string) =>
    request<TranscodeJob>(`/api/v1/transcode/jobs/${encodeURIComponent(id)}/retry`, {
      method: "POST",
    }),
  retrySelectedTranscodes: (job_ids: string[]) =>
    request<{ requeued: number }>("/api/v1/transcode/retry-selected", {
      method: "POST",
      body: JSON.stringify({ job_ids }),
    }),
  retryFailedTranscodes: () =>
    request<{ requeued: number }>("/api/v1/transcode/retry-failed", { method: "POST" }),
  cancelPendingTranscodes: () =>
    request<{ cancelled: number }>("/api/v1/transcode/cancel-pending", { method: "POST" }),

  changePassword: (current_password: string, new_password: string, new_username?: string) =>
    request<{ status: string; user?: User }>("/api/v1/auth/password", {
      method: "POST",
      body: JSON.stringify({
        current_password,
        new_password,
        ...(new_username !== undefined && new_username.trim() !== ""
          ? { new_username: new_username.trim() }
          : {}),
      }),
    }),
  updateProfile: (display_name: string, bio: string) =>
    request<User>("/api/v1/auth/profile", {
      method: "PATCH",
      body: JSON.stringify({ display_name, bio }),
    }),
  uploadAvatar: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<User>("/api/v1/auth/avatar", { method: "POST", body: form });
  },
  deleteAvatar: () => request<User>("/api/v1/auth/avatar", { method: "DELETE" }),

  uploadChunkedFile: async (
    file: File,
    opts: {
      title?: string;
      artist_name?: string;
      age_rating?: string;
      visibility?: string;
      is_ai_generated?: boolean;
      canonical_tags?: string[];
      storage_strategy?: string;
      duplicate_policy?: string;
      chunk_size?: number;
      resume_upload_id?: string;
      onSession?: (uploadId: string) => void;
    },
    onProgress?: (pct: number) => void
  ): Promise<AssetView> => {
    let uploadId = opts.resume_upload_id || "";
    let chunkSize = opts.chunk_size ?? 4 * 1024 * 1024;
    let totalChunks = 0;
    let receivedSet = new Set<number>();

    if (uploadId) {
      try {
        const status = await request<{
          upload_id: string;
          chunk_size: number;
          total_chunks: number;
          received: number[];
        }>(`/api/v1/upload/chunks/${encodeURIComponent(uploadId)}`);
        chunkSize = status.chunk_size;
        totalChunks = status.total_chunks;
        receivedSet = new Set(status.received || []);
      } catch {
        uploadId = "";
      }
    }

    if (!uploadId) {
      const init = await request<{ upload_id: string; chunk_size: number; total_chunks: number }>(
        "/api/v1/upload/chunks/init",
        {
          method: "POST",
          body: JSON.stringify({
            filename: file.name,
            total_size: file.size,
            chunk_size: chunkSize,
            title: opts.title,
            artist_name: opts.artist_name,
            age_rating: opts.age_rating,
            visibility: opts.visibility,
            is_ai_generated: opts.is_ai_generated,
            canonical_tags: opts.canonical_tags,
            storage_strategy: opts.storage_strategy,
            duplicate_policy: opts.duplicate_policy,
            last_modified_ms: file.lastModified > 0 ? String(file.lastModified) : undefined,
          }),
        }
      );
      uploadId = init.upload_id;
      chunkSize = init.chunk_size;
      totalChunks = init.total_chunks;
      opts.onSession?.(uploadId);
    }

    const csrf = readCSRFCookie();
    for (let i = 0; i < totalChunks; i++) {
      if (receivedSet.has(i)) {
        onProgress?.(Math.min(95, Math.round(((i + 1) / totalChunks) * 95)));
        continue;
      }
      const start = i * chunkSize;
      const end = Math.min(file.size, start + chunkSize);
      const blob = file.slice(start, end);
      const headers: Record<string, string> = { "Content-Type": "application/octet-stream" };
      if (csrf) headers["X-CSRF-Token"] = csrf;

      let lastErr: Error | null = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const resp = await fetch(`/api/v1/upload/chunks/${encodeURIComponent(uploadId)}/${i}`, {
            method: "PUT",
            credentials: "include",
            headers,
            body: blob,
          });
          if (!resp.ok) {
            const errText = await resp.text();
            let msg = `Chunk ${i} failed (HTTP ${resp.status})`;
            try {
              const j = JSON.parse(errText) as { error?: string };
              if (j.error) msg = j.error;
            } catch {
              // ignore
            }
            throw new ApiError(resp.status, msg);
          }
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err instanceof Error ? err : new Error(String(err));
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
          }
        }
      }
      if (lastErr) throw lastErr;
      onProgress?.(Math.min(95, Math.round(((i + 1) / totalChunks) * 95)));
    }
    const asset = await request<AssetView>(
      `/api/v1/upload/chunks/${encodeURIComponent(uploadId)}/complete`,
      { method: "POST" }
    );
    onProgress?.(100);
    return asset;
  },

  getLikes: (key: string) =>
    request<LikeSummary>(`/api/v1/assets/${encodeURIComponent(key)}/likes`),
  likeAsset: (key: string) =>
    request<LikeSummary>(`/api/v1/assets/${encodeURIComponent(key)}/likes`, { method: "PUT" }),
  unlikeAsset: (key: string) =>
    request<LikeSummary>(`/api/v1/assets/${encodeURIComponent(key)}/likes`, { method: "DELETE" }),

  listComments: (key: string) =>
    request<AssetComment[]>(`/api/v1/assets/${encodeURIComponent(key)}/comments`),
  addComment: (key: string, content: string) =>
    request<AssetComment>(`/api/v1/assets/${encodeURIComponent(key)}/comments`, {
      method: "POST",
      body: JSON.stringify({ content }),
    }),
  deleteComment: (key: string, commentId: string) =>
    request<{ status: string }>(
      `/api/v1/assets/${encodeURIComponent(key)}/comments/${encodeURIComponent(commentId)}`,
      { method: "DELETE" }
    ),

  listShareLinks: (key: string) =>
    request<ShareLinkItem[]>(`/api/v1/assets/${encodeURIComponent(key)}/share-links`),
  createShareLink: (
    key: string,
    payload: { password?: string; expire_days?: number; max_uses?: number }
  ) =>
    request<{ token: string; url: string; meta: ShareLinkItem }>(
      `/api/v1/assets/${encodeURIComponent(key)}/share-links`,
      { method: "POST", body: JSON.stringify(payload) }
    ),
  revokeShareLink: (id: string) =>
    request<{ status: string }>(`/api/v1/share-links/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  resolveShareLink: (token: string, password?: string) =>
    request<ShareLinkResolved>(`/api/v1/share/${encodeURIComponent(token)}`, {
      headers: password ? { "X-Share-Password": password } : undefined,
    }),

  listShortLinks: (key: string) =>
    request<ShortLinkItem[]>(`/api/v1/assets/${encodeURIComponent(key)}/short-links`),
  createShortLink: (key: string, payload: { slug?: string; expire_days?: number }) =>
    request<{ url: string; meta: ShortLinkItem }>(
      `/api/v1/assets/${encodeURIComponent(key)}/short-links`,
      { method: "POST", body: JSON.stringify(payload) }
    ),
  revokeShortLink: (id: string) =>
    request<{ status: string }>(`/api/v1/short-links/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  listNotifications: (limit = 30) =>
    request<{ items: NotificationItem[]; unread: number }>(
      `/api/v1/notifications${buildParams({ limit })}`
    ),
  markNotificationsRead: (id?: string) =>
    request<{ status: string }>("/api/v1/notifications/read", {
      method: "POST",
      body: JSON.stringify({ id: id || "" }),
    }),

  exportTagsUrl: (format: "csv" | "json" = "csv") =>
    `/api/v1/tags/export${buildParams({ format })}`,

  // Phase 6: Groups, Shared Albums, Personal Links, Timeline Views & Batch Import Jobs
  listGroups: () => request<ShareGroup[]>("/api/v1/groups"),
  createGroup: (name: string, description: string) =>
    request<ShareGroup>("/api/v1/groups", {
      method: "POST",
      body: JSON.stringify({ name, description }),
    }),
  getGroup: (id: string) => request<ShareGroupDetail>(`/api/v1/groups/${encodeURIComponent(id)}`),
  deleteGroup: (id: string) =>
    request<{ status: string }>(`/api/v1/groups/${encodeURIComponent(id)}`, { method: "DELETE" }),
  inviteGroupMember: (groupId: string, username: string, role: "admin" | "member" = "member") =>
    request<ShareGroupInvite>(`/api/v1/groups/${encodeURIComponent(groupId)}/invites`, {
      method: "POST",
      body: JSON.stringify({ username, role }),
    }),
  updateGroupMember: (groupId: string, userId: string, role: "admin" | "member") =>
    request<{ status: string }>(
      `/api/v1/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(userId)}`,
      { method: "PATCH", body: JSON.stringify({ role }) }
    ),
  removeGroupMember: (groupId: string, userId: string) =>
    request<{ status: string }>(
      `/api/v1/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(userId)}`,
      { method: "DELETE" }
    ),
  listMyGroupInvites: () => request<ShareGroupInvite[]>("/api/v1/group-invites"),
  respondGroupInvite: (inviteId: string, accept: boolean) =>
    request<{ status: string }>(`/api/v1/group-invites/${encodeURIComponent(inviteId)}/respond`, {
      method: "POST",
      body: JSON.stringify({ accept }),
    }),

  listAlbums: () => request<Album[]>("/api/v1/albums"),
  createAlbum: (payload: { name: string; description?: string; visibility?: "private" | "public" }) =>
    request<Album>("/api/v1/albums", { method: "POST", body: JSON.stringify(payload) }),
  getAlbum: (id: string) => request<AlbumDetail>(`/api/v1/albums/${encodeURIComponent(id)}`),
  updateAlbum: (
    id: string,
    patch: { name?: string; description?: string; visibility?: "private" | "public"; cover_asset_key?: string }
  ) =>
    request<Album>(`/api/v1/albums/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteAlbum: (id: string) =>
    request<{ status: string }>(`/api/v1/albums/${encodeURIComponent(id)}`, { method: "DELETE" }),
  addAlbumAssets: (id: string, asset_keys: string[]) =>
    request<{ added: number }>(`/api/v1/albums/${encodeURIComponent(id)}/assets`, {
      method: "POST",
      body: JSON.stringify({ asset_keys }),
    }),
  removeAlbumAsset: (id: string, key: string) =>
    request<{ status: string }>(
      `/api/v1/albums/${encodeURIComponent(id)}/assets/${encodeURIComponent(key)}`,
      { method: "DELETE" }
    ),
  setAlbumACL: (albumId: string, groupId: string, permission: "view" | "upload" | "edit") =>
    request<{ status: string }>(
      `/api/v1/albums/${encodeURIComponent(albumId)}/acl/${encodeURIComponent(groupId)}`,
      { method: "PUT", body: JSON.stringify({ permission }) }
    ),
  removeAlbumACL: (albumId: string, groupId: string) =>
    request<{ status: string }>(
      `/api/v1/albums/${encodeURIComponent(albumId)}/acl/${encodeURIComponent(groupId)}`,
      { method: "DELETE" }
    ),
  createAlbumShareLink: (
    albumId: string,
    payload: { password?: string; expire_days?: number; max_uses?: number }
  ) =>
    request<{ token: string; url: string; meta: AlbumShareLinkItem }>(
      `/api/v1/albums/${encodeURIComponent(albumId)}/share-links`,
      { method: "POST", body: JSON.stringify(payload) }
    ),
  revokeAlbumShareLink: (id: string) =>
    request<{ status: string }>(`/api/v1/album-share-links/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  resolveAlbumShareLink: (token: string, password?: string) =>
    request<AlbumShareResolved>(`/api/v1/album-share/${encodeURIComponent(token)}`, {
      headers: password ? { "X-Share-Password": password } : undefined,
    }),

  listMyShortLinks: () => request<ShortLinkItem[]>("/api/v1/my/short-links"),
  updateShortLink: (id: string, patch: { slug?: string; expire_days?: number }) =>
    request<ShortLinkItem>(`/api/v1/short-links/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  listMyShareLinks: () => request<ShareLinkItem[]>("/api/v1/my/share-links"),

  listTimelineViews: () => request<TimelineView[]>("/api/v1/timeline/views"),
  saveTimelineView: (payload: {
    name: string;
    query: string;
    time_field: string;
    granularity: "day" | "month" | "year";
    after_date?: string;
    before_date?: string;
  }) =>
    request<TimelineView>("/api/v1/timeline/views", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deleteTimelineView: (id: string) =>
    request<{ status: string }>(`/api/v1/timeline/views/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  listImportJobs: (limit = 30) =>
    request<ImportJob[]>(`/api/v1/import/jobs${buildParams({ limit })}`),
  createImportJob: (source_type: ImportJob["source_type"], config: ImportJobConfig) =>
    request<ImportJob>("/api/v1/import/jobs", {
      method: "POST",
      body: JSON.stringify({ source_type, config }),
    }),
  pauseImportJob: (id: string) =>
    request<ImportJob>(`/api/v1/import/jobs/${encodeURIComponent(id)}/pause`, { method: "POST" }),
  resumeImportJob: (id: string) =>
    request<ImportJob>(`/api/v1/import/jobs/${encodeURIComponent(id)}/resume`, { method: "POST" }),
  retryFailedImportJob: (id: string) =>
    request<ImportJob>(`/api/v1/import/jobs/${encodeURIComponent(id)}/retry-failed`, { method: "POST" }),
  cancelImportJob: (id: string) =>
    request<ImportJob>(`/api/v1/import/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST" }),
};
