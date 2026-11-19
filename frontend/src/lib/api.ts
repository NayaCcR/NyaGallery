import type {
  ApiTokenSummary,
  AvatarMode,
  AccessLogResponse,
  AssetSiblingResponse,
  ApiTokenListResponse,
  Asset,
  AssetApiExamplesResponse,
  ApiAddressesResponse,
  NotificationsResponse,
  AccessGroupsResponse,
  MigrationConfigResponse,
  PermissionGroupsResponse,
  ShareGroup,
  VirtualFoldersResponse,
  BackendConfig,
  DeveloperConfigResponse,
  DeveloperConsoleResponse,
  IssueTokenResponse,
  LoginResponse,
  MeResponse,
  UserProfileResponse,
  MisskeyConfigResponse,
  MisskeySyncOptions,
  MisskeySyncResponse,
  MisskeyTokenListResponse,
  MisskeyTokenSummary,
  FanboxConfigResponse,
  FanboxLoginResponse,
  FanboxSessionListResponse,
  FanboxSessionSummary,
  FanboxSyncOptions,
  FanboxSyncResponse,
  XConfigResponse,
  XSyncOptions,
  XSyncResponse,
  XTokenListResponse,
  XTokenSummary,
  PixivConfigResponse,
  PixivCookieListResponse,
  PixivCookieSummary,
  PixivOAuthExchangeResponse,
  PixivOAuthVisibleSession,
  PixivOAuthStartResponse,
  PixivSyncOptions,
  PixivSyncResponse,
  PixivTokenListResponse,
  PixivTokenSummary,
  Post,
  PostListResponse,
  PostSort,
  SearchOrder,
  RebuildResult,
  SearchResponse,
  SearchSort,
  RegistrationInvite,
  RegistrationInviteCreate,
  RegistrationInviteListResponse,
  RegistrationStatusResponse,
  SecuritySettings,
  SiteConfigResponse,
  StorageStrategiesResponse,
  TagCatalogResponse,
  TagSuggestResponse,
  TagSuggestion,
  TagSummaryResponse,
  TimelineResponse,
  EntityListResponse,
  EntitySummary,
  EntityTimelineResponse,
  TranscodeJobResponse,
  BulkTranscodeRetryResponse,
  PixivPreviewItem,
  SyncResolveResponse,
  TimelineView,
  NotificationPreferences,
  PluginItem,
  PluginsResponse,
  ImportConfigResponse,
  ImportJob,
  BulkVisibilityResponse,
  TranscodeJob,
  UploadHistoryResponse,
  UploadLogResponse,
  UserListResponse,
  UserSummary,
} from "./types";

const TOKEN_KEY = "nya.token";
const CSRF_COOKIE = "nya_csrf";

export type ShareAlbumPermission = "view" | "edit" | "upload";

export interface ShareAlbumGroup {
  group_id: number;
  group_name: string;
  permission: ShareAlbumPermission;
}

export interface ShareAlbum {
  id: number;
  owner_user_id: number;
  name: string;
  description: string;
  asset_keys: string[];
  groups: ShareAlbumGroup[];
  created_at: string | null;
  updated_at: string | null;
}

export class ApiError extends Error {
  constructor(public readonly status: number, message: string, public readonly body?: unknown) {
    super(message);
    this.name = "ApiError";
  }
}

export function readToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function readCsrfToken(): string | null {
  if (typeof document === "undefined") return null;
  const escaped = CSRF_COOKIE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = document.cookie.match(new RegExp(`(?:^|; )${escaped}=([^;]*)`));
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

type RequestOptions = Omit<RequestInit, "body"> & {
  body?: BodyInit | object | null;
  token?: string | null;
  json?: boolean;
};

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers = new Headers(options.headers);
  const token = options.token === undefined ? readToken() : options.token;
  if (token) headers.set("authorization", `Bearer ${token}`);
  const method = (options.method || "GET").toUpperCase();
  const unsafe = !["GET", "HEAD", "OPTIONS"].includes(method);
  if (unsafe && !headers.has("x-csrf-token")) {
    const csrf = readCsrfToken();
    if (csrf) headers.set("x-csrf-token", csrf);
  }

  let body: BodyInit | undefined;
  if (options.body == null) {
    body = undefined;
  } else if (
    options.json !== false &&
    typeof options.body === "object" &&
    !(options.body instanceof FormData) &&
    !(options.body instanceof Blob) &&
    !(options.body instanceof URLSearchParams) &&
    !(options.body instanceof ArrayBuffer)
  ) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(options.body);
  } else {
    body = options.body as BodyInit;
  }

  const res = await fetch(path, { ...options, headers, body, credentials: options.credentials ?? "same-origin" });

  if (!res.ok) {
    let detail: unknown = undefined;
    try {
      detail = await res.json();
    } catch {
      try {
        detail = await res.text();
      } catch {
        /* ignore */
      }
    }
    const message =
      (detail && typeof detail === "object" && "detail" in detail && typeof (detail as { detail: unknown }).detail === "string"
        ? (detail as { detail: string }).detail
        : null) || `${res.status} ${res.statusText}`;
    throw new ApiError(res.status, message, detail);
  }

  if (res.status === 204) return undefined as T;
  const contentType = res.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    return (await res.json()) as T;
  }
  return (await res.text()) as unknown as T;
}

export const NyaApi = {
  health: () => api<{ ok: boolean; storage: string }>("/health"),

  siteConfig: () => api<SiteConfigResponse>("/api/site/config", { token: null }),

  storageStrategies: () => api<StorageStrategiesResponse>("/api/storage/strategies"),

  me: () => api<MeResponse>("/api/me"),

  login: (username: string, password: string, remember = true) =>
    api<LoginResponse>("/api/auth/login", {
      method: "POST",
      body: { username, password, remember },
      token: null,
    }),

  registrationStatus: () => api<RegistrationStatusResponse>("/api/auth/registration", { token: null }),

  register: (username: string, password: string, inviteCode?: string, remember = true) =>
    api<LoginResponse>("/api/auth/register", {
      method: "POST",
      body: { username, password, invite_code: inviteCode?.trim() ? inviteCode.trim() : null, remember },
      token: null,
    }),

  logout: () =>
    api<{ ok: boolean }>("/api/auth/logout", {
      method: "POST",
      body: {},
      token: null,
    }),

  changePassword: (oldPassword: string, newPassword: string) =>
    api<{ ok: boolean; username: string }>("/api/auth/password", {
      method: "POST",
      body: { old_password: oldPassword, new_password: newPassword },
    }),

  updateMyProfile: (payload: {
    nickname?: string;
    email?: string;
    avatar_mode?: AvatarMode;
    gravatar_email?: string;
    avatar_custom_url?: string;
    clear_uploaded_avatar?: boolean;
  }) =>
    api<UserProfileResponse>("/api/me/profile", {
      method: "PATCH",
      body: payload,
    }),

  uploadMyAvatar: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return api<UserProfileResponse>("/api/me/avatar", {
      method: "POST",
      body: form,
    });
  },

  deleteMyAvatar: () =>
    api<UserProfileResponse>("/api/me/avatar", {
      method: "DELETE",
    }),

  parseSearchQuery: (q: string) => api<{ query: string; after: string | null; before: string | null; terms: string[]; excluded_terms: string[] }>(`/api/search/parse?q=${encodeURIComponent(q)}`),
  search: (params: { q?: string; limit?: number; offset?: number; sort?: SearchSort; order?: SearchOrder }) => {
    const search = new URLSearchParams();
    if (params.q) search.set("q", params.q);
    search.set("limit", String(params.limit ?? 50));
    search.set("offset", String(params.offset ?? 0));
    if (params.sort) search.set("sort", params.sort);
    if (params.order) search.set("order", params.order);
    return api<SearchResponse>(`/api/search?${search.toString()}`);
  },

  timeline: (params: { time_field: string; limit?: number; offset?: number; before?: string | null; q?: string }) => {
    const search = new URLSearchParams({ time_field: params.time_field, limit: String(params.limit ?? 40), offset: String(params.offset ?? 0) });
    if (params.before) search.set("before", params.before);
    if (params.q) search.set("q", params.q);
    return api<TimelineResponse>(`/api/timeline?${search.toString()}`);
  },
  entities: () => api<EntityListResponse>("/api/entities"),
  createEntity: (payload: { type: string; entity_id: string; name: string; metadata?: Record<string, unknown>; asset_keys?: string[] }) => api<EntitySummary>("/api/entities", { method: "POST", body: payload }),
  updateEntity: (id: number, payload: { type: string; entity_id: string; name: string; metadata?: Record<string, unknown>; asset_keys?: string[] }) => api<EntitySummary>(`/api/entities/${id}`, { method: "PUT", body: payload }),
  deleteEntity: (id: number) => api<{ id: number; deleted: boolean }>(`/api/entities/${id}`, { method: "DELETE" }),
  linkEntityAssets: (id: number, asset_keys: string[]) => api<EntitySummary>(`/api/entities/${id}/assets`, { method: "POST", body: { asset_keys } }),
  unlinkEntityAsset: (id: number, assetKey: string) => api<{ entity_id: number; asset_key: string; deleted: boolean }>(`/api/entities/${id}/assets/${encodeURIComponent(assetKey)}`, { method: "DELETE" }),
  entityTimeline: (id: number, params: { limit?: number; offset?: number } = {}) => api<EntityTimelineResponse>(`/api/entities/${id}/timeline?limit=${params.limit ?? 40}&offset=${params.offset ?? 0}`),

  posts: (
    params: {
      limit?: number;
      offset?: number;
      source?: string;
      q?: string;
      sort?: PostSort;
      order?: SearchOrder;
      include_sensitive?: boolean;
    } = {}
  ) => {
    const search = new URLSearchParams();
    search.set("limit", String(params.limit ?? 20));
    search.set("offset", String(params.offset ?? 0));
    if (params.source) search.set("source", params.source);
    if (params.q) search.set("q", params.q);
    if (params.sort) search.set("sort", params.sort);
    if (params.order) search.set("order", params.order);
    if (params.include_sensitive) search.set("include_sensitive", "true");
    return api<PostListResponse>(`/api/posts?${search.toString()}`);
  },

  post: (postKey: string) => api<Post>(`/api/posts/${encodeURIComponent(postKey)}`),

  asset: (assetKey: string) => api<Asset>(`/api/assets/${encodeURIComponent(assetKey)}`),

  assetApiExamples: (assetKey: string) =>
    api<AssetApiExamplesResponse>(`/api/assets/${encodeURIComponent(assetKey)}/api-examples`),
  assetVisibility: (assetKey: string) => api<{ visibility: "public" | "private" }>(`/api/assets/${encodeURIComponent(assetKey)}/visibility`),
  sensitiveAssetCount: () => api<{ count: number }>("/api/search/sensitive-count"),
  plugins: () => api<PluginsResponse>("/api/plugins"),
  setPluginEnabled: (name: string, enabled: boolean) =>
    api<{ item: PluginItem | null; disabled_sections: string[] }>(`/api/plugins/${encodeURIComponent(name)}`, { method: "PUT", body: { enabled } }),
  scanPlugins: () =>
    api<{ discovered: string[]; failed: string[]; items: PluginItem[]; disabled_sections: string[] }>("/api/plugins/scan", { method: "POST" }),
  reloadPlugin: (name: string) =>
    api<{ item: PluginItem | null; items: PluginItem[]; disabled_sections: string[] }>(`/api/plugins/${encodeURIComponent(name)}/reload`, { method: "POST" }),
  unloadPlugin: (name: string, deleteFiles = false) =>
    api<{ name: string; deleted_files: boolean; items: PluginItem[]; disabled_sections: string[] }>(
      `/api/plugins/${encodeURIComponent(name)}${deleteFiles ? "?delete_files=true" : ""}`,
      { method: "DELETE" }
    ),
  installPluginFile: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return api<{ code?: string; detail?: string }>("/api/plugins/install/file", {
      method: "POST",
      body: form,
    });
  },
  installPluginUrl: (url: string) =>
    api<{ code?: string; detail?: string }>("/api/plugins/install/url", {
      method: "POST",
      body: { url },
    }),
  timelineViews: () => api<{ items: TimelineView[] }>("/api/me/timeline-views"),
  saveTimelineView: ({ name, ...view }: TimelineView) =>
    api<TimelineView>(`/api/me/timeline-views/${encodeURIComponent(name)}`, { method: "PUT", body: view }),
  deleteTimelineView: (name: string) =>
    api<{ name: string; deleted: boolean }>(`/api/me/timeline-views/${encodeURIComponent(name)}`, { method: "DELETE" }),
  updateAssetVisibility: (assetKey: string, visibility: "public" | "private") => api<{ visibility: "public" | "private" }>(`/api/assets/${encodeURIComponent(assetKey)}/visibility`, { method: "PUT", body: { visibility } }),
  bulkAssetVisibility: (assetKeys: string[], visibility: "public" | "private") =>
    api<BulkVisibilityResponse>("/api/assets/visibility/bulk", { method: "POST", body: { asset_keys: assetKeys, visibility } }),
  bulkRetryTranscode: (assetKeys: string[], onlyFailed = true) =>
    api<BulkTranscodeRetryResponse>("/api/transcode/retry-bulk", { method: "POST", body: { asset_keys: assetKeys, only_failed: onlyFailed } }),
  apiAddresses: () => api<ApiAddressesResponse>("/api/me/api-addresses"),
  userPreferences: () => api<{ fit_mode: "fit" | "fill"; show_sensitive: boolean; show_ai: boolean }>("/api/user-preferences"),
  updateUserPreferences: (payload: { fit_mode: "fit" | "fill"; show_sensitive: boolean; show_ai: boolean }) => api<{ fit_mode: "fit" | "fill"; show_sensitive: boolean; show_ai: boolean }>("/api/user-preferences", { method: "PUT", body: payload }),
  notifications: (unreadOnly = false) => api<NotificationsResponse>(`/api/notifications?unread_only=${unreadOnly}`),
  notificationPreferences: () => api<NotificationPreferences>("/api/notification-preferences"),
  updateNotificationPreferences: (payload: NotificationPreferences) =>
    api<NotificationPreferences>("/api/notification-preferences", { method: "PUT", body: payload }),
  markNotificationsRead: (notification_ids: number[] = []) => api<{ marked: number }>("/api/notifications/read", { method: "POST", body: { notification_ids } }),
  createShareLink: (assetKey: string, payload: { is_public?: boolean; password?: string; expires_at?: string }) =>
    api<{ id: number; token: string; asset_key: string; is_public: boolean; expires_at: string | null }>(`/api/assets/${encodeURIComponent(assetKey)}/share-links`, { method: "POST", body: payload }),
  assetShareLinks: (assetKey: string) => api<{ items: Array<{ id: number; asset_key: string; token_prefix: string; is_public: boolean; expires_at: string | null; revoked_at: string | null; access_count: number }> }>(`/api/assets/${encodeURIComponent(assetKey)}/share-links`),
  revokeShareLink: (linkId: number) => api<{ id: number; revoked: boolean }>(`/api/share-links/${linkId}`, { method: "DELETE" }),
  createShortLink: (assetKey: string, payload: { slug?: string; expires_at?: string }) => api<{ id: number; slug: string; asset_key: string; expires_at: string | null; url: string }>(`/api/assets/${encodeURIComponent(assetKey)}/short-links`, { method: "POST", body: payload }),
  assetShortLinks: (assetKey: string) => api<{ items: Array<{ id: number; slug: string; asset_key: string; expires_at: string | null; revoked_at: string | null }> }>(`/api/assets/${encodeURIComponent(assetKey)}/short-links`),
  revokeShortLink: (linkId: number) => api<{ id: number; revoked: boolean }>(`/api/short-links/${linkId}`, { method: "DELETE" }),

  shareAccessLogs: (limit = 50, offset = 0, assetKey = "", status = "") => api<{ items: Array<{ id: number; share_link_id: number; asset_key: string; status: string; client_ip: string; user_agent: string; created_at: string | null }>; limit: number; offset: number }>(`/api/share-links/logs?limit=${limit}&offset=${offset}&asset_key=${encodeURIComponent(assetKey)}&status=${encodeURIComponent(status)}`),

  accessGroups: () => api<AccessGroupsResponse>("/api/access/groups"),
  myShareGroupInvitations: () => api<{ items: Array<{ id: number; group_id: number; group_name: string; created_at: string | null }> }>("/api/access/invitations"),
  respondShareGroupInvitation: (inviteId: number, decision: "accept" | "decline") => api<{ id: number; status: string }>(`/api/access/invitations/${inviteId}/${decision}`, { method: "POST" }),
  myShortLinks: () => api<{ items: Array<{ id: number; slug: string; asset_key: string; expires_at: string | null; revoked_at: string | null }> }>("/api/me/short-links"),
  updateShortLink: (id: number, slug: string, expires_at?: string | null) => api<{ id: number; slug: string; asset_key: string; expires_at: string | null; revoked_at: string | null }>(`/api/short-links/${id}`, { method: "PUT", body: { slug, expires_at: expires_at || null } }),
  permissionGroups: () => api<PermissionGroupsResponse>("/api/access/permission-groups"),
  shareAlbums: () => api<{ items: ShareAlbum[] }>("/api/share/albums"),
  createShareAlbum: (payload: { name: string; description: string; asset_keys: string[] }) =>
    api<ShareAlbum>("/api/share/albums", { method: "POST", body: payload }),
  updateShareAlbum: (id: number, payload: { name: string; description: string; asset_keys: string[] }) =>
    api<ShareAlbum>(`/api/share/albums/${id}`, { method: "PUT", body: payload }),
  deleteShareAlbum: (id: number) =>
    api<{ id: number; deleted: boolean }>(`/api/share/albums/${id}`, { method: "DELETE" }),
  bindShareAlbumGroup: (albumId: number, group_id: number, permission: ShareAlbumPermission) =>
    api<{ album_id: number; group_id: number; permission: string }>(`/api/share/albums/${albumId}/groups`, { method: "POST", body: { group_id, permission } }),
  unbindShareAlbumGroup: (albumId: number, groupId: number) =>
    api<{ album_id: number; group_id: number; deleted: boolean }>(`/api/share/albums/${albumId}/groups/${groupId}`, { method: "DELETE" }),
  createAccessGroup: (name: string, member_usernames: string[]) =>
    api<ShareGroup>("/api/access/groups", { method: "POST", body: { name, member_usernames } }),
  inviteShareGroupMember: (groupId: number, username: string) =>
    api<{ id: number; group_id: number; username: string; status: string }>(`/api/access/groups/${groupId}/invites`, { method: "POST", body: { username } }),
  setShareGroupMemberRole: (groupId: number, userId: number, role: "admin" | "member") =>
    api<{ group_id: number; user_id: number; role: string }>(`/api/access/groups/${groupId}/members/${userId}/role`, { method: "PUT", body: { role } }),
  updateAccessGroup: (id: number, name: string, member_usernames: string[]) =>
    api<ShareGroup>(`/api/access/groups/${id}`, { method: "PUT", body: { name, member_usernames } }),
  deleteAccessGroup: (id: number) =>
    api<{ id: number; deleted: boolean }>(`/api/access/groups/${id}`, { method: "DELETE" }),
  bulkBindAssetGroup: (asset_keys: string[], group_id: number, permission: "view" | "edit" | "upload") =>
    api<{ group_id: number; permission: string; asset_keys: string[]; bound: number }>("/api/assets/acl/groups/bulk", { method: "POST", body: { asset_keys, group_id, permission } }),
  bulkCreateShortLinks: (asset_keys: string[], expires_at?: string) =>
    api<{ items: Array<{ id: number; asset_key: string; slug: string; expires_at: string | null; url: string }> }>("/api/short-links/bulk", { method: "POST", body: { asset_keys, expires_at } }),
  myShareGroups: () => api<{ items: Array<{ id: number; name: string }> }>("/api/access/my-groups"),
  assetGroupBindings: (assetKey: string) => api<{ items: Array<{ group_id: string; group_name: string; permission: "view" | "edit" | "upload" }> }>(`/api/assets/${encodeURIComponent(assetKey)}/acl/groups`),
  bindAssetGroup: (assetKey: string, group_id: number, permission: "view" | "edit" | "upload") => api<{ asset_key: string; group_id: number; permission: string }>(`/api/assets/${encodeURIComponent(assetKey)}/acl/groups`, { method: "POST", body: { group_id, permission } }),
  unbindAssetGroup: (assetKey: string, groupId: number) => api<{ asset_key: string; group_id: number; deleted: boolean }>(`/api/assets/${encodeURIComponent(assetKey)}/acl/groups/${groupId}`, { method: "DELETE" }),
  virtualFolders: () => api<VirtualFoldersResponse>("/api/virtual-folders"),
  putVirtualFolder: (name: string, query: string, group = "custom", description = "") =>
    api(`/api/virtual-folders/${encodeURIComponent(name)}`, { method: "PUT", body: { name, query, group, description } }),
  deleteVirtualFolder: (name: string) => api(`/api/virtual-folders/${encodeURIComponent(name)}`, { method: "DELETE" }),
  importConfig: () => api<ImportConfigResponse>("/api/import/config"),
  importJobs: () => api<{ items: ImportJob[] }>("/api/import/jobs"),
  createImportJob: (source_type: string, source_config: Record<string, unknown> = {}) => api<ImportJob>("/api/import/jobs", { method: "POST", body: { source_type, source_config } }),
  importJobAction: (jobId: string, action: "pause" | "resume" | "retry_failed") => api<ImportJob>(`/api/import/jobs/${encodeURIComponent(jobId)}/actions`, { method: "POST", body: { action } }),
  deleteImportJob: (jobId: string) => api<{ job_id: string; deleted: boolean }>(`/api/import/jobs/${encodeURIComponent(jobId)}`, { method: "DELETE" }),
  migrationConfig: () => api<MigrationConfigResponse>("/api/migration/config"),
  updateMigrationConfig: (metadata_mode: "file" | "database") =>
    api<MigrationConfigResponse & { backup_path?: string | null; restart_required?: boolean }>("/api/migration/config", { method: "PUT", body: { metadata_mode } }),

  assetSiblings: (assetKey: string) =>
    api<AssetSiblingResponse>(`/api/assets/${encodeURIComponent(assetKey)}/siblings`),

  tagSuggest: (q: string, limit = 20) => {
    const search = new URLSearchParams({ q, limit: String(limit) });
    return api<TagSuggestResponse>(`/api/tags/suggest?${search.toString()}`);
  },

  tagCatalog: () => api<TagCatalogResponse>("/api/tags/catalog"),

  tagSummary: () => api<TagSummaryResponse>("/api/tags/summary"),

  exportTagSummary: () =>
    api<{ path: string; total: number }>("/api/tags/summary/export", {
      method: "POST",
      body: {},
    }),

  updateTagAliases: (tagName: string, aliases: string[]) =>
    api<TagSuggestion>(`/api/tags/${encodeURIComponent(tagName)}/aliases`, {
      method: "PUT",
      body: { aliases },
    }),

  updateTagRelations: (tagName: string, implications: string[], suggestions?: string[]) =>
    api<TagSuggestion>(`/api/tags/${encodeURIComponent(tagName)}/relations`, {
      method: "PUT",
      body: { implications, suggestions },
    }),

  updateTagLabels: (tagName: string, labels: Record<string, string>) =>
    api<TagSuggestion>(`/api/tags/${encodeURIComponent(tagName)}/labels`, {
      method: "PUT",
      body: { labels },
    }),

  updateAssetTags: (assetKey: string, canonical_tags: string[]) =>
    api<Asset>(`/api/assets/${encodeURIComponent(assetKey)}/tags`, {
      method: "POST",
      body: { canonical_tags },
    }),

  deleteAsset: (assetKey: string) =>
    api<Asset>(`/api/assets/${encodeURIComponent(assetKey)}`, { method: "DELETE" }),

  cleanupAsset: (assetKey: string) =>
    api<{ asset_key: string; status: string; deleted_files: unknown }>(
      `/api/assets/${encodeURIComponent(assetKey)}/cleanup`,
      { method: "DELETE" }
    ),

  uploadAsset: (form: FormData) =>
    api<Asset>("/api/upload", { method: "POST", body: form, json: false }),
  initChunkUpload: (payload: { filename: string; total_size: number; total_chunks: number; chunk_size: number; sha256: string; content_type?: string }) =>
    api<{ upload_id: string }>("/api/upload/chunks/init", { method: "POST", body: payload }),
  chunkUploadStatus: (uploadId: string) =>
    api<{ upload_id: string; total_chunks: number; chunk_size: number; received: number[] }>(`/api/upload/chunks/${encodeURIComponent(uploadId)}`),
  uploadChunk: (uploadId: string, index: number, chunk: Blob) =>
    api<{ received: number[] }>(`/api/upload/chunks/${encodeURIComponent(uploadId)}/${index}`, { method: "PUT", body: chunk, json: false }),
  completeChunkUpload: (uploadId: string, form?: FormData) =>
    api<Asset>(`/api/upload/chunks/${encodeURIComponent(uploadId)}/complete`, { method: "POST", body: form, json: false }),

  uploadRemote: (payload: { url: string; title?: string; artist_name?: string; canonical_tags?: string[]; generate_cache?: boolean; storage_strategy?: string }) =>
    api<Asset>("/api/upload/url", { method: "POST", body: payload }),

  rebuild: (generate_cache = false) =>
    api<{ assets: number; tags: number; duplicates: number; posts?: number; post_attachments?: number; media: unknown[] }>(
      "/api/rebuild",
      { method: "POST", body: { generate_cache } }
    ),

  generateMedia: (asset_key?: string) =>
    api<{ items: unknown[] }>("/api/media/generate", {
      method: "POST",
      body: { asset_key: asset_key ?? null },
    }),

  uploadHistory: (limit = 50, offset = 0) =>
    api<UploadHistoryResponse>(`/api/uploads/history?limit=${limit}&offset=${offset}`),

  uploadLogs: (limit = 50, offset = 0) =>
    api<UploadLogResponse>(`/api/uploads/logs?limit=${limit}&offset=${offset}`),

  transcodeJobs: (limit = 50, offset = 0) =>
    api<TranscodeJobResponse>(`/api/transcode/jobs?limit=${limit}&offset=${offset}`),

  startTranscode: (assetKey: string, targetFormat: "auto" | "avif" | "webp" = "auto") =>
    api<{ job: TranscodeJob | null; status: string }>(
      `/api/transcode/assets/${encodeURIComponent(assetKey)}/start`,
      { method: "POST", body: { target_format: targetFormat } }
    ),
  cancelAllTranscode: () =>
    api<{ cancelled: number }>("/api/transcode/cancel-all", { method: "POST" }),

  securitySettings: () => api<SecuritySettings>("/api/security/settings"),

  updateSecuritySettings: (settings: Partial<SecuritySettings>) =>
    api<SecuritySettings>("/api/security/settings", {
      method: "PUT",
      body: settings,
    }),

  accessLogs: (limit = 80, offset = 0, q = "", filters: { assetKey?: string; userId?: string; accessType?: string; createdAfter?: string; createdBefore?: string } = {}) => {
    const search = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (q.trim()) search.set("q", q.trim());
    if (filters.assetKey?.trim()) search.set("asset_key", filters.assetKey.trim());
    if (filters.userId?.trim()) search.set("user_id", filters.userId.trim());
    if (filters.accessType?.trim()) search.set("access_type", filters.accessType.trim());
    if (filters.createdAfter) search.set("created_after", filters.createdAfter);
    if (filters.createdBefore) search.set("created_before", filters.createdBefore);
    return api<AccessLogResponse>(`/api/security/access-logs?${search.toString()}`);
  },

  registrationInvites: () => api<RegistrationInviteListResponse>("/api/registration/invites"),

  createRegistrationInvite: (payload: RegistrationInviteCreate) =>
    api<RegistrationInvite & { code: string }>("/api/registration/invites", { method: "POST", body: payload }),

  revokeRegistrationInvite: (inviteId: number) =>
    api<RegistrationInvite>(`/api/registration/invites/${inviteId}`, { method: "DELETE" }),

  developerConfig: () => api<DeveloperConfigResponse>("/api/developer/config"),

  updateDeveloperConfig: (config: BackendConfig) =>
    api<DeveloperConfigResponse>("/api/developer/config", {
      method: "PUT",
      body: { config },
    }),

  developerConsole: () => api<DeveloperConsoleResponse>("/api/developer/console"),

  developerResetPassword: (username: string, newPassword: string) =>
    api<UserSummary>("/api/developer/console/reset-password", {
      method: "POST",
      body: { username, new_password: newPassword },
    }),

  pixivConfig: () => api<PixivConfigResponse>("/api/sync/pixiv/config"),

  pixivLogs: (limit = 50, offset = 0) =>
    api<UploadLogResponse>(`/api/sync/pixiv/logs?limit=${limit}&offset=${offset}`),

  pixivOAuthStart: () =>
    api<PixivOAuthStartResponse>("/api/sync/pixiv/oauth/start", {
      method: "POST",
      body: {},
    }),

  pixivOAuthExchange: (payload: { code?: string; callback_url?: string; code_verifier: string; state?: string }) =>
    api<PixivOAuthExchangeResponse>("/api/sync/pixiv/oauth/exchange", {
      method: "POST",
      body: payload,
    }),

  pixivOAuthVisibleStart: (payload: { username?: string; password?: string; timeout_seconds?: number } = {}) =>
    api<PixivOAuthVisibleSession>("/api/sync/pixiv/oauth/visible/start", {
      method: "POST",
      body: payload,
    }),

  pixivOAuthVisibleStatus: (sessionId: string) =>
    api<PixivOAuthVisibleSession>(`/api/sync/pixiv/oauth/visible/${encodeURIComponent(sessionId)}`),

  resolveSyncTargets: (text: string) =>
    api<SyncResolveResponse>("/api/sync/resolve", { method: "POST", body: { text } }),

  previewPixiv: (pids: string[], options: PixivSyncOptions = {}) =>
    api<{ items: PixivPreviewItem[] }>("/api/sync/pixiv/preview", { method: "POST", body: { pids, options } }),

  syncPixivPid: (pid: string, options: PixivSyncOptions = {}) =>
    api<PixivSyncResponse>(
      `/api/sync/pixiv/${encodeURIComponent(pid)}`,
      { method: "POST", body: options }
    ),

  syncPixivUser: (uid: string, options: PixivSyncOptions = {}) =>
    api<PixivSyncResponse>(
      `/api/sync/pixiv/user/${encodeURIComponent(uid)}`,
      { method: "POST", body: options }
    ),

  syncPixivBookmarks: (uid: string, options: PixivSyncOptions = {}) =>
    api<PixivSyncResponse>(
      `/api/sync/pixiv/bookmarks/${encodeURIComponent(uid)}`,
      { method: "POST", body: options }
    ),

  misskeyConfig: () => api<MisskeyConfigResponse>("/api/sync/misskey/config"),

  misskeyLogs: (limit = 50, offset = 0) =>
    api<UploadLogResponse>(`/api/sync/misskey/logs?limit=${limit}&offset=${offset}`),

  syncMisskeyUser: (username: string, options: MisskeySyncOptions = {}) =>
    api<MisskeySyncResponse>(
      `/api/sync/misskey/user/${encodeURIComponent(username)}`,
      { method: "POST", body: options }
    ),

  userMisskeyTokens: (username: string) =>
    api<MisskeyTokenListResponse>(`/api/users/${encodeURIComponent(username)}/misskey-tokens`),

  saveMisskeyToken: (
    username: string,
    payload: { token: string; label?: string; host?: string; misskey_user?: Record<string, unknown> | null }
  ) =>
    api<MisskeyTokenSummary>(
      `/api/users/${encodeURIComponent(username)}/misskey-token`,
      { method: "POST", body: payload }
    ),

  updateMisskeyToken: (tokenId: number, label: string) =>
    api<MisskeyTokenSummary>(
      `/api/misskey-tokens/${encodeURIComponent(String(tokenId))}`,
      { method: "PATCH", body: { label } }
    ),

  revokeMisskeyToken: (tokenId: number) =>
    api<MisskeyTokenSummary>(
      `/api/misskey-tokens/${encodeURIComponent(String(tokenId))}`,
      { method: "DELETE" }
    ),

  fanboxConfig: () => api<FanboxConfigResponse>("/api/sync/fanbox/config"),

  fanboxLogs: (limit = 50, offset = 0) =>
    api<UploadLogResponse>(`/api/sync/fanbox/logs?limit=${limit}&offset=${offset}`),

  fanboxLogin: (payload: { cookie?: string; pixiv_cookie_id?: number; label?: string; headless?: boolean; save?: boolean }) =>
    api<FanboxLoginResponse>("/api/sync/fanbox/login", { method: "POST", body: payload }),

  syncFanboxCreator: (creatorId: string, options: FanboxSyncOptions = {}) =>
    api<FanboxSyncResponse>(
      `/api/sync/fanbox/creator/${encodeURIComponent(creatorId)}`,
      { method: "POST", body: options }
    ),

  syncFanboxPosts: (targets: string[], options: FanboxSyncOptions = {}) =>
    api<FanboxSyncResponse>("/api/sync/fanbox/posts", { method: "POST", body: { ...options, targets } }),

  userFanboxSessions: (username: string) =>
    api<FanboxSessionListResponse>(`/api/users/${encodeURIComponent(username)}/fanbox-sessions`),

  saveFanboxSession: (
    username: string,
    payload: { session_id: string; label?: string; source?: string; fanbox_user?: Record<string, unknown> | null }
  ) =>
    api<FanboxSessionSummary>(
      `/api/users/${encodeURIComponent(username)}/fanbox-session`,
      { method: "POST", body: payload }
    ),

  updateFanboxSession: (sessionId: number, label: string) =>
    api<FanboxSessionSummary>(
      `/api/fanbox-sessions/${encodeURIComponent(String(sessionId))}`,
      { method: "PATCH", body: { label } }
    ),

  revokeFanboxSession: (sessionId: number) =>
    api<FanboxSessionSummary>(
      `/api/fanbox-sessions/${encodeURIComponent(String(sessionId))}`,
      { method: "DELETE" }
    ),

  xConfig: () => api<XConfigResponse>("/api/sync/x/config"),

  xLogs: (limit = 50, offset = 0) =>
    api<UploadLogResponse>(`/api/sync/x/logs?limit=${limit}&offset=${offset}`),

  syncXUser: (screenName: string, options: XSyncOptions = {}) =>
    api<XSyncResponse>(
      `/api/sync/x/user/${encodeURIComponent(screenName)}`,
      { method: "POST", body: options }
    ),

  syncXPosts: (targets: string[], options: XSyncOptions = {}) =>
    api<XSyncResponse>("/api/sync/x/posts", { method: "POST", body: { ...options, targets } }),

  userXTokens: (username: string) =>
    api<XTokenListResponse>(`/api/users/${encodeURIComponent(username)}/x-tokens`),

  saveXToken: (
    username: string,
    payload: { token: string; ct0?: string; label?: string; host?: string; x_user?: Record<string, unknown> | null }
  ) =>
    api<XTokenSummary>(
      `/api/users/${encodeURIComponent(username)}/x-token`,
      { method: "POST", body: payload }
    ),

  updateXToken: (tokenId: number, label: string) =>
    api<XTokenSummary>(
      `/api/x-tokens/${encodeURIComponent(String(tokenId))}`,
      { method: "PATCH", body: { label } }
    ),

  revokeXToken: (tokenId: number) =>
    api<XTokenSummary>(
      `/api/x-tokens/${encodeURIComponent(String(tokenId))}`,
      { method: "DELETE" }
    ),

  userPixivTokens: (username: string) =>
    api<PixivTokenListResponse>(`/api/users/${encodeURIComponent(username)}/pixiv-tokens`),

  savePixivToken: (
    username: string,
    payload: { refresh_token: string; label?: string; pixiv_user?: Record<string, unknown> | null }
  ) =>
    api<PixivTokenSummary>(
      `/api/users/${encodeURIComponent(username)}/pixiv-token`,
      { method: "POST", body: payload }
    ),

  updatePixivToken: (tokenId: number, label: string) =>
    api<PixivTokenSummary>(
      `/api/pixiv-tokens/${encodeURIComponent(String(tokenId))}`,
      { method: "PATCH", body: { label } }
    ),

  revokePixivToken: (tokenId: number) =>
    api<PixivTokenSummary>(
      `/api/pixiv-tokens/${encodeURIComponent(String(tokenId))}`,
      { method: "DELETE" }
    ),

  userPixivCookies: (username: string) =>
    api<PixivCookieListResponse>(`/api/users/${encodeURIComponent(username)}/pixiv-cookies`),

  savePixivCookie: (
    username: string,
    payload: { cookie: string; label?: string; pixiv_user?: Record<string, unknown> | null }
  ) =>
    api<PixivCookieSummary>(
      `/api/users/${encodeURIComponent(username)}/pixiv-cookie`,
      { method: "POST", body: payload }
    ),

  updatePixivCookie: (cookieId: number, label: string) =>
    api<PixivCookieSummary>(
      `/api/pixiv-cookies/${encodeURIComponent(String(cookieId))}`,
      { method: "PATCH", body: { label } }
    ),

  revokePixivCookie: (cookieId: number) =>
    api<PixivCookieSummary>(
      `/api/pixiv-cookies/${encodeURIComponent(String(cookieId))}`,
      { method: "DELETE" }
    ),

  createUser: (username: string, password: string, role: string) =>
    api<UserSummary>("/api/users", {
      method: "POST",
      body: { username, password, role },
    }),

  users: () => api<UserListResponse>("/api/users"),

  resetUserPassword: (username: string, newPassword: string) =>
    api<UserSummary>(`/api/users/${encodeURIComponent(username)}/password`, {
      method: "POST",
      body: { new_password: newPassword },
    }),

  issueToken: (username: string, label = "", scopes?: string[]) =>
    api<IssueTokenResponse>(
      `/api/users/${encodeURIComponent(username)}/token`,
      { method: "POST", body: { label, scopes } }
    ),

  userTokens: (username: string) =>
    api<ApiTokenListResponse>(`/api/users/${encodeURIComponent(username)}/tokens`),

  updateTokenScopes: (tokenId: number, scopes?: string[]) =>
    api<ApiTokenSummary>(`/api/tokens/${encodeURIComponent(String(tokenId))}`, {
      method: "PATCH", body: { scopes },
    }),

  revokeToken: (tokenId: number) =>
    api<{ id: number; is_active: boolean; revoked_at: string | null }>(
      `/api/tokens/${encodeURIComponent(String(tokenId))}`,
      { method: "DELETE" }
    ),
};

export async function downloadOriginalAsset(asset: Asset): Promise<void> {
  const token = readToken();
  if (!token && readCsrfToken()) {
    const res = await fetch(fileUrl.original(asset.asset_key), { credentials: "same-origin" });
    await saveOriginalDownload(asset, res);
    return;
  }
  if (!token) {
    throw new ApiError(401, "Sign in required to download originals");
  }

  const res = await fetch(fileUrl.original(asset.asset_key), {
    headers: {
      authorization: `Bearer ${token}`,
    },
  });

  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      const detail = await res.json();
      if (detail && typeof detail === "object" && "detail" in detail) {
        const value = (detail as { detail: unknown }).detail;
        if (typeof value === "string") message = value;
      }
    } catch {
      /* keep HTTP status */
    }
    throw new ApiError(res.status, message);
  }

  const blob = await res.blob();
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filenameFromDisposition(res.headers.get("content-disposition"))
    || filenameWithOriginalSuffix(asset.original_filename, asset.original_path)
    || filenameFromPath(asset.original_path)
    || `${asset.asset_key}.bin`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(url);
}

async function saveOriginalDownload(asset: Asset, res: Response): Promise<void> {
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      const detail = await res.json();
      if (detail && typeof detail === "object" && "detail" in detail) {
        const value = (detail as { detail: unknown }).detail;
        if (typeof value === "string") message = value;
      }
    } catch {
      /* keep HTTP status */
    }
    throw new ApiError(res.status, message);
  }

  const blob = await res.blob();
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filenameFromDisposition(res.headers.get("content-disposition"))
    || filenameWithOriginalSuffix(asset.original_filename, asset.original_path)
    || filenameFromPath(asset.original_path)
    || `${asset.asset_key}.bin`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(url);
}

function filenameFromDisposition(value: string | null): string | null {
  if (!value) return null;
  const utf8Match = value.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) return decodeURIComponent(utf8Match[1]);
  const plainMatch = value.match(/filename="?([^";]+)"?/i);
  return plainMatch?.[1] ?? null;
}

function filenameFromPath(path: string): string | null {
  const name = path.split(/[\\/]/).filter(Boolean).pop();
  return name || null;
}

function filenameWithOriginalSuffix(name: string, path: string): string | null {
  if (!name) return null;
  const suffix = filenameFromPath(path)?.match(/(\.[^.]+)$/)?.[1] ?? "";
  return suffix && !name.toLowerCase().endsWith(suffix.toLowerCase()) ? `${name}${suffix}` : name;
}

// File URLs (no JSON, used as <img src>).
export const fileUrl = {
  preview: (assetKey: string) => `/api/assets/${encodeURIComponent(assetKey)}/preview`,
  thumb: (assetKey: string) => `/api/assets/${encodeURIComponent(assetKey)}/thumb`,
  original: (assetKey: string) => `/api/assets/${encodeURIComponent(assetKey)}/original`,
  randomPreview: (q?: string) => {
    const search = new URLSearchParams();
    if (q) search.set("q", q);
    const qs = search.toString();
    return qs ? `/api/img/random?${qs}` : "/api/img/random";
  },
  randomByTag: (tag: string) => `/api/img/${encodeURIComponent(tag)}`,
};
