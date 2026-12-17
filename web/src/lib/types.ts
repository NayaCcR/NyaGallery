export interface UserPreferences {
  view_fit: "fill" | "fit";
  show_r18: boolean;
  show_r18g: boolean;
  show_ai: boolean;
}

export interface User {
  id: string;
  username: string;
  role: "viewer" | "editor" | "admin" | "master";
  status: string;
  display_name: string;
  bio?: string;
  avatar_url?: string;
  must_change_password?: boolean;
  permissions: string[];
  preferences: UserPreferences;
}

export interface SetupStatus {
  initialized: boolean;
  drivers?: string[];
  default_storage?: string;
  default_base_url?: string;
  allow_guest_view?: boolean;
  registration_mode?: "closed" | "open" | "invite";
  runtime_status?: PluginRuntimeInfo;
}

export interface AuthMeResponse {
  authenticated: boolean;
  user: User | null;
  allow_guest_view: boolean;
  registration_mode: "closed" | "open" | "invite";
}

export interface APIToken {
  id: string;
  user_id: string;
  name: string;
  token_prefix: string;
  scopes?: string[];
  last_used_at?: string;
  expires_at?: string;
  revoked_at?: string;
  created_at: string;
}

export type AssetMediaType = "visual" | "image" | "video" | "text" | "all";

export interface TextContentView {
  asset_key: string;
  content: string;
  format: "markdown" | "plain" | "json" | "yaml" | "toml" | "csv" | string;
  mime_type: string;
  file_size: number;
  char_count: number;
  line_count: number;
  word_count: number;
  truncated: boolean;
}

export interface AssetDescriptionInfo {
  text: string;
  origin: "none" | "source" | "post" | "manual" | "edited";
  source_label?: string;
  source_text?: string;
  attachment_alt?: string;
  is_manually_edited: boolean;
  edited_at?: string;
  edited_by?: string;
  linked_post_key?: string;
  linked_post_url?: string;
  linked_post_cw?: string;
}

export interface SourceTagDetail {
  name: string;
  translated_name?: string;
  locale?: string;
}

export interface AssetView {
  asset_key: string;
  source: string;
  source_id: string;
  page_index?: number;
  title: string;
  artist_id?: string;
  artist_name?: string;
  original_url?: string;
  original_filename: string;
  original_path: string;
  metadata_group_key: string;
  storage_strategy?: string;
  file_sha256: string;
  file_size?: number;
  mime_type?: string;
  width?: number;
  height?: number;
  source_type?: string;
  age_rating?: string;
  is_ai_generated?: boolean;
  is_animated?: boolean;
  source_tags: string[];
  source_tag_details?: SourceTagDetail[];
  canonical_tags: string[];
  derived_tags: string[];
  artwork_date?: string;
  source_updated_date?: string;
  published_at?: string;
  source_updated_at?: string;
  captured_at?: string;
  uploaded_at?: string;
  scraped_at?: string;
  ingested_at: string;
  uploader_user_id?: string;
  uploader_username?: string;
  visibility?: string;
  deletion_status?: string;
  deleted_at?: string;
  original_api_url: string;
  preview_api_url: string;
  thumb_api_url: string;
  description_info?: AssetDescriptionInfo;
  duplicate_skipped?: boolean;
  extra?: Record<string, unknown>;
}

export interface StorageStrategyConfig {
  name: string;
  type: "local" | "webdav" | "upyun" | "oss" | "s3" | "onedrive";
  prefix?: string;
  timeout_seconds?: number;
  is_default: boolean;
  enabled: boolean;
  root_path?: string;
  endpoint?: string;
  region?: string;
  bucket?: string;
  username?: string;
  password?: string;
  access_key_id?: string;
  access_key_secret?: string;
  token?: string;
  refresh_token?: string;
  client_id?: string;
  client_secret?: string;
  tenant_id?: string;
  path_style?: boolean;
}

export interface FFmpegStatus {
  available: boolean;
  path?: string;
  version?: string;
}

export interface TranscodeJob {
  id: string;
  asset_key: string;
  target_format: string;
  status: "pending" | "running" | "succeeded" | "failed";
  progress: number;
  preview_path?: string;
  thumb_path?: string;
  error_message?: string;
  attempts: number;
  created_at: string;
  started_at?: string;
  finished_at?: string;
  original_filename?: string;
  original_path?: string;
  title?: string;
  mime_type?: string;
  width?: number;
  height?: number;
  file_size?: number;
  is_animated?: boolean;
  preview_api_url?: string;
  thumb_api_url?: string;
  original_api_url?: string;
}

export interface WatchDir {
  id: string;
  path: string;
  conflict_policy: "skip" | "replace";
  default_artist: string;
  default_rating: string;
  default_visibility: string;
  storage_strategy: string;
  enabled: boolean;
  last_scan_at?: string;
  imported_count: number;
  last_error?: string;
  created_at: string;
  updated_at: string;
}

export interface WatchScanReport {
  watch_id: string;
  scanned: number;
  imported: number;
  skipped: number;
  errors: string[];
}

export interface PluginConfigFieldSchema {
  key: string;
  type: "string" | "secret" | "number" | "boolean" | "select";
  label: string;
  description?: string;
  placeholder?: string;
  required?: boolean;
  default?: unknown;
  options?: Array<{ value: string; label: string }>;
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  api_version: string;
  description?: string;
  author?: string;
  runtime: string;
  env_scope?: string;
  entry: string;
  dependencies?: string[];
  permissions?: string[];
  requires?: string[];
  optional_requires?: string[];
  provides?: string[];
  url_patterns?: string[];
  events?: string[];
  config_schema?: PluginConfigFieldSchema[];
}

export interface PluginView {
  manifest: PluginManifest;
  bundled: boolean;
  enabled: boolean;
  last_status: string;
  last_error?: string;
  config: Record<string, unknown>;
  dependents?: string[];
}

export interface PluginRuntimeInfo {
  wasm_ready: boolean;
  native_ready: boolean;
  uv_available: boolean;
  uv_path?: string;
  uv_version?: string;
  uv_source?: "configured" | "managed" | "cwd" | "path" | string;
  python_ready: boolean;
  python_path?: string;
  python_version?: string;
  python_has_pip?: boolean;
  python_is_conda?: boolean;
  configured_python_path?: string;
  configured_uv_path?: string;
  auto_bootstrap_uv?: boolean;
  python_envs: string[];
}

export interface PythonProbeResult {
  valid: boolean;
  path: string;
  version?: string;
  executable?: string;
  has_pip: boolean;
  is_conda: boolean;
  error?: string;
}

export interface UVBootstrapResult {
  uv_path: string;
  version: string;
  source: string;
  shared_env_python?: string;
}

export interface PluginSyncLog {
  id: string;
  plugin_id: string;
  user_id?: string;
  target_input: string;
  status: "running" | "succeeded" | "failed";
  assets_created: number;
  posts_created: number;
  asset_keys: string[];
  error_message?: string;
  created_at: string;
  finished_at?: string;
}

export interface PluginPreviewResponse {
  plugin_id: string;
  artworks?: Array<{
    source: string;
    source_id: string;
    title: string;
    artist_name?: string;
    age_rating?: string;
    source_tags?: string[];
    media?: Array<{ url?: string; filename?: string; width?: number; height?: number }>;
  }>;
  posts?: Array<{
    source: string;
    source_id: string;
    author_name?: string;
    content: string;
  }>;
}

export interface PluginScrapeOutcome {
  log: PluginSyncLog;
  assets: AssetView[];
  posts: GalleryPost[];
  plugin_id: string;
}

export interface SearchQueryParsed {
  required?: string[];
  excluded?: string[];
  filename_required?: string[];
  filename_excluded?: string[];
  exclude_hidden: boolean;
}

export interface AssetListResult {
  items: AssetView[];
  total: number;
  limit: number;
  offset: number;
  parsed_query: SearchQueryParsed;
  sort_by: string;
  sort_order: "asc" | "desc";
}

export interface NaturalQueryPlan {
  query: string;
  after?: string;
  before?: string;
  terms: string[];
  excluded_terms: string[];
}

export interface TimelineGroup {
  bucket: string;
  count: number;
  items: AssetView[];
}

export interface TimelineResult {
  time_field: string;
  granularity: "day" | "month" | "year";
  total: number;
  groups: TimelineGroup[];
}

export interface TagCategory {
  name: string;
  color: string;
  order: number;
  is_default: boolean;
}

export interface CanonicalTag {
  name: string;
  category: string;
  aliases: string[];
  labels: Record<string, string>;
  implications: string[];
  suggestions: string[];
  description?: string;
}

export interface TagStatItem {
  name: string;
  category: string;
  count: number;
  labels?: Record<string, string>;
  aliases?: string[];
  description?: string;
}

export interface PostAttachment {
  asset_key?: string;
  remote_url?: string;
  thumbnail_url?: string;
  mime_type?: string;
  width?: number;
  height?: number;
  description?: string;
  is_sensitive?: boolean;
}

export interface GalleryPost {
  post_key: string;
  source: string;
  source_id: string;
  author_key: string;
  author_id?: string;
  author_name?: string;
  author_handle?: string;
  author_avatar_url?: string;
  content: string;
  content_warning?: string;
  posted_at?: string;
  scraped_at: string;
  source_url?: string;
  language?: string;
  visibility?: string;
  age_rating?: string;
  tags: string[];
  canonical_tags: string[];
  attachments: PostAttachment[];
  metrics?: Record<string, number>;
}

export interface PostListResult {
  items: GalleryPost[];
  total: number;
  limit: number;
  offset: number;
}

export interface EntityItem {
  id: string;
  type: string;
  entity_id: string;
  name: string;
  metadata: Record<string, unknown>;
  asset_count: number;
  created_at: string;
  updated_at: string;
}

export interface VirtualFolder {
  name: string;
  group: string;
  query: string;
  description: string;
}

export interface LibraryStats {
  total_assets: number;
  total_posts: number;
  total_tags: number;
  total_entities: number;
  total_folders: number;
  total_bytes: number;
  assets_by_source: Record<string, number>;
}

export interface RebuildReport {
  assets_indexed: number;
  posts_indexed: number;
  warnings: string[];
  duration_ms: number;
}

export interface VerifyReport {
  checked: number;
  ok: number;
  issues: Array<{ asset_key: string; path: string; reason: string }>;
}

export interface SiteConfig {
  app_name: string;
  icp_beian: string;
  allow_guest_view: boolean;
  registration_mode: "closed" | "open" | "invite";
  comments_enabled: boolean;
}

export interface UserAdminItem {
  id: string;
  username: string;
  role: "viewer" | "editor" | "admin" | "master";
  status: "active" | "disabled";
  display_name: string;
  must_change_password?: boolean;
  created_at: string;
  updated_at: string;
}

export interface InviteCodeItem {
  id: string;
  role: "viewer" | "editor" | "admin" | "master";
  created_by?: string;
  max_uses: number;
  used_count: number;
  expires_at?: string;
  revoked_at?: string;
  created_at: string;
}

export interface AuditLogItem {
  id: string;
  user_id?: string;
  username: string;
  action: string;
  resource_type: string;
  resource_id: string;
  detail: Record<string, unknown>;
  ip: string;
  user_agent: string;
  status_code: number;
  created_at: string;
}

export interface AccessLogItem {
  id: string;
  user_id?: string;
  username: string;
  asset_key: string;
  access_type: string;
  ip: string;
  user_agent: string;
  status_code: number;
  created_at: string;
}

export interface SecurityPolicy {
  rate_limit_enabled: boolean;
  requests_per_min: number;
  burst: number;
  auth_req_per_min: number;
  blocked_ips: string[];
  blocked_uas: string[];
  registration_mode: "closed" | "open" | "invite";
  allow_guest_view: boolean;
  comments_enabled: boolean;
  app_name: string;
  icp_beian: string;
}

export interface SecurityMetrics {
  blocked_requests: number;
  rate_limited_requests: number;
  tracked_ips: number;
}

export interface SecurityState {
  policy: SecurityPolicy;
  metrics: SecurityMetrics;
}

export interface SensitiveCount {
  hidden_total: number;
  hidden_r18: number;
  hidden_r18g: number;
  hidden_ai: number;
}

export interface BulkAssetResult {
  action: string;
  processed: number;
  skipped: number;
  errors?: string[];
}

export interface LikeSummary {
  count: number;
  liked: boolean;
}

export interface AssetComment {
  id: string;
  asset_key: string;
  user_id: string;
  username: string;
  display_name: string;
  avatar_url?: string;
  content: string;
  created_at: string;
}

export interface ShareLinkItem {
  id: string;
  token_prefix: string;
  asset_key: string;
  created_by?: string;
  has_password: boolean;
  max_uses: number;
  access_count: number;
  expires_at?: string;
  revoked_at?: string;
  created_at: string;
}

export interface ShareLinkResolved {
  link: ShareLinkItem;
  asset: AssetView;
}

export interface ShortLinkItem {
  id: string;
  slug: string;
  asset_key: string;
  created_by?: string;
  access_count: number;
  expires_at?: string;
  revoked_at?: string;
  created_at: string;
}

export interface NotificationItem {
  id: string;
  user_id: string;
  kind: string;
  title: string;
  body: string;
  link: string;
  read_at?: string;
  created_at: string;
}

export interface ShareGroup {
  id: string;
  name: string;
  description: string;
  owner_user_id: string;
  owner_name?: string;
  my_role?: "owner" | "admin" | "member";
  member_count: number;
  created_at: string;
  updated_at: string;
}

export interface ShareGroupMember {
  group_id: string;
  user_id: string;
  username: string;
  display_name: string;
  avatar_url?: string;
  role: "owner" | "admin" | "member";
  created_at: string;
}

export interface ShareGroupInvite {
  id: string;
  group_id: string;
  group_name?: string;
  inviter_user_id?: string;
  inviter_username?: string;
  invitee_user_id: string;
  invitee_username?: string;
  role: "admin" | "member";
  status: string;
  created_at: string;
  responded_at?: string;
}

export interface ShareGroupDetail {
  group: ShareGroup;
  members: ShareGroupMember[];
  invites: ShareGroupInvite[];
}

export interface Album {
  id: string;
  name: string;
  description: string;
  owner_user_id: string;
  owner_name?: string;
  cover_asset_key?: string;
  cover_thumb_url?: string;
  visibility: "private" | "public";
  asset_count: number;
  permission: "owner" | "edit" | "upload" | "view";
  created_at: string;
  updated_at: string;
}

export interface AlbumACLItem {
  album_id: string;
  group_id: string;
  group_name: string;
  permission: "view" | "upload" | "edit";
}

export interface AlbumShareLinkItem {
  id: string;
  token_prefix: string;
  album_id: string;
  created_by?: string;
  has_password: boolean;
  max_uses: number;
  access_count: number;
  expires_at?: string;
  revoked_at?: string;
  created_at: string;
}

export interface AlbumDetail {
  album: Album;
  assets: AssetView[];
  acl: AlbumACLItem[];
  share_links: AlbumShareLinkItem[];
}

export interface AlbumShareResolved {
  link: AlbumShareLinkItem;
  album: Album;
  assets: AssetView[];
}

export interface TimelineView {
  id: string;
  user_id: string;
  name: string;
  query: string;
  time_field: string;
  granularity: "day" | "month" | "year";
  after_date?: string;
  before_date?: string;
  created_at: string;
}

export interface ImportJobConfig {
  local_path?: string;
  urls?: string[];
  source_strategy?: string;
  source_prefix?: string;
  artist_name?: string;
  age_rating?: string;
  visibility?: string;
  storage_strategy?: string;
  duplicate_policy?: string;
  canonical_tags?: string[];
  allowed_roots?: string[];
}

export interface ImportFailedItem {
  ref: string;
  error: string;
}

export interface ImportJob {
  id: string;
  user_id?: string;
  source_type: "local_dir" | "url_list" | "storage_strategy";
  status: "pending" | "running" | "paused" | "completed" | "failed" | "cancelled";
  config: ImportJobConfig;
  total_items: number;
  processed_items: number;
  imported_items: number;
  skipped_items: number;
  failed_items: number;
  checkpoint: number;
  error_message?: string;
  failed_list: ImportFailedItem[];
  created_at: string;
  started_at?: string;
  finished_at?: string;
  updated_at: string;
}
