import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  Camera,
  Code2,
  KeyRound,
  Link2,
  Lock,
  Pencil,
  Plus,
  Save,
  Settings,
  SlidersHorizontal,
  Trash2,
  UserCircle2,
} from "lucide-react";
import { Badge, Button, CopyButton, Input, Switch, Textarea, useToast } from "@nayaccr/ui";
import { Page, PageHeading, Section } from "@/components/layout/page";
import { WorkspaceModeCard } from "@/components/layout/shell/workspace-mode-card";
import { useAuth } from "@/components/providers/auth-provider";
import { useI18n } from "@/components/providers/locale-provider";
import { api } from "@/lib/api";

export function SettingsPage() {
  const { t } = useI18n();
  const { user, refresh, updatePreferences } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const avatarInputRef = useRef<HTMLInputElement>(null);

  const [displayName, setDisplayName] = useState(user?.display_name || "");
  const [bio, setBio] = useState(user?.bio || "");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  const [tokenName, setTokenName] = useState("");
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [editingShortId, setEditingShortId] = useState<string | null>(null);
  const [editingSlug, setEditingSlug] = useState("");

  const myShortLinksQuery = useQuery({
    queryKey: ["my", "short-links"],
    queryFn: () => api.listMyShortLinks(),
    enabled: Boolean(user),
  });
  const myShareLinksQuery = useQuery({
    queryKey: ["my", "share-links"],
    queryFn: () => api.listMyShareLinks(),
    enabled: Boolean(user),
  });

  const updateShortLinkMutation = useMutation({
    mutationFn: ({ id, slug }: { id: string; slug: string }) => api.updateShortLink(id, { slug }),
    onSuccess: () => {
      setEditingShortId(null);
      setEditingSlug("");
      void qc.invalidateQueries({ queryKey: ["my", "short-links"] });
      toast({ variant: "success", title: t("短链已更新", "Short link updated") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const revokeShortLinkMutation = useMutation({
    mutationFn: (id: string) => api.revokeShortLink(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["my", "short-links"] });
      toast({ variant: "success", title: t("短链已撤销", "Short link revoked") });
    },
  });

  const revokeShareLinkMutation = useMutation({
    mutationFn: (id: string) => api.revokeShareLink(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["my", "share-links"] });
      toast({ variant: "success", title: t("分享链接已撤销", "Share link revoked") });
    },
  });

  useEffect(() => {
    if (!user) return;
    setDisplayName(user.display_name || "");
    setBio(user.bio || "");
  }, [user]);

  const updateProfileMutation = useMutation({
    mutationFn: () => api.updateProfile(displayName.trim(), bio.trim()),
    onSuccess: async () => {
      await refresh();
      toast({ variant: "success", title: t("个人资料已更新", "Profile updated") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const uploadAvatarMutation = useMutation({
    mutationFn: (file: File) => api.uploadAvatar(file),
    onSuccess: async () => {
      await refresh();
      toast({ variant: "success", title: t("头像已更新", "Avatar updated") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const deleteAvatarMutation = useMutation({
    mutationFn: () => api.deleteAvatar(),
    onSuccess: async () => {
      await refresh();
      toast({ variant: "success", title: t("头像已移除", "Avatar removed") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const changePasswordMutation = useMutation({
    mutationFn: () => api.changePassword(currentPassword, newPassword),
    onSuccess: () => {
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      toast({ variant: "success", title: t("密码修改成功", "Password updated") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const tokensQuery = useQuery({
    queryKey: ["auth", "tokens"],
    queryFn: () => api.listTokens(),
    enabled: Boolean(user),
  });

  const createTokenMutation = useMutation({
    mutationFn: () => api.createToken(tokenName.trim() || "API Token", []),
    onSuccess: (res) => {
      setTokenName("");
      setIssuedToken(res.token);
      void qc.invalidateQueries({ queryKey: ["auth", "tokens"] });
      toast({ variant: "success", title: t("API Token 已签发", "API token created") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) => api.revokeToken(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["auth", "tokens"] });
      toast({ variant: "success", title: t("Token 已吊销", "Token revoked") });
    },
  });

  if (!user) return null;

  return (
    <Page width="narrow">
      <PageHeading
        icon={<Settings className="h-5 w-5" />}
        title={t("偏好设置", "Settings")}
        description={t("个人资料、密码安全、内容偏好与 API 令牌。", "Profile, password security, content preferences and API tokens.")}
      />

      <Section
        icon={<UserCircle2 className="h-4 w-4" />}
        title={t("个人资料与头像", "Profile & Avatar")}
        description={t("自定义展示昵称、简介和头像，用于个人资料与导航栏显示。", "Customize your display name, bio, and avatar.")}
        bodyClassName="space-y-4"
      >
        <div className="flex flex-wrap items-center gap-4">
          {user.avatar_url ? (
            <img
              src={user.avatar_url}
              alt={user.display_name || user.username}
              className="h-16 w-16 rounded-full object-cover ring-2 ring-border"
            />
          ) : (
            <div className="grid h-16 w-16 place-items-center rounded-full bg-primary/15 text-xl font-semibold text-primary ring-2 ring-border">
              {(user.display_name || user.username).slice(0, 1).toUpperCase()}
            </div>
          )}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => avatarInputRef.current?.click()}
                disabled={uploadAvatarMutation.isPending}
              >
                <Camera className="mr-1.5 h-3.5 w-3.5" />
                {t("上传头像", "Upload Avatar")}
              </Button>
              {user.avatar_url && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => deleteAvatarMutation.mutate()}
                  disabled={deleteAvatarMutation.isPending}
                >
                  {t("移除头像", "Remove")}
                </Button>
              )}
            </div>
            <p className="text-[11px] text-muted-foreground">
              {t("支持 PNG / JPEG / WebP / GIF，大小不超过 4 MB。", "PNG, JPEG, WebP or GIF up to 4 MB.")}
            </p>
            <input
              ref={avatarInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) uploadAvatarMutation.mutate(file);
                e.target.value = "";
              }}
            />
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">{t("登录账号", "Username")}</label>
            <Input value={user.username} disabled />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground">{t("展示昵称", "Display Name")}</label>
            <Input
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder={user.username}
              maxLength={64}
            />
          </div>
        </div>

        <div className="space-y-1">
          <label className="text-xs text-muted-foreground">{t("个人简介", "Bio")}</label>
          <Textarea
            rows={2}
            value={bio}
            onChange={(e) => setBio(e.target.value)}
            placeholder={t("写一句话介绍自己…", "Tell something about yourself...")}
            maxLength={500}
          />
        </div>

        <Button
          size="sm"
          onClick={() => updateProfileMutation.mutate()}
          disabled={updateProfileMutation.isPending}
        >
          <Save className="mr-1.5 h-3.5 w-3.5" />
          {t("保存资料", "Save Profile")}
        </Button>
      </Section>

      <WorkspaceModeCard />

      <Section
        icon={<SlidersHorizontal className="h-4 w-4" />}
        title={t("内容偏好", "Content preferences")}
        description={t("保存到账号，在所有设备上生效。", "Saved to your account across devices.")}
        bodyClassName="divide-y divide-border/50 py-1"
      >
          <ToggleRow
            label={t("显示 R-18 内容", "Show R-18 content")}
            description={t("在画廊、时间线和帖子流中展示 R-18 作品", "Include R-18 works in the gallery and feeds")}
            checked={user.preferences.show_r18}
            onChange={(checked) => void updatePreferences({ show_r18: checked })}
          />
          <ToggleRow
            label={t("显示 R-18G 内容", "Show R-18G content")}
            description={t("在画廊、时间线和帖子流中展示 R-18G 作品", "Include R-18G works in the gallery and feeds")}
            checked={user.preferences.show_r18g}
            onChange={(checked) => void updatePreferences({ show_r18g: checked })}
          />
          <ToggleRow
            label={t("显示 AI 生成作品", "Show AI-generated works")}
            description={t("关闭后隐藏标记为 AI 生成的作品", "Hide works marked as AI-generated when off")}
            checked={user.preferences.show_ai}
            onChange={(checked) => void updatePreferences({ show_ai: checked })}
          />
      </Section>

      <Section
        icon={<Lock className="h-4 w-4" />}
        title={t("修改密码", "Change Password")}
        description={t("建议使用至少 8 位包含字母与数字的强密码。", "Use a strong password of at least 8 characters.")}
        bodyClassName="space-y-3"
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <Input
            type="password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            placeholder={t("当前密码", "Current password")}
          />
          <Input
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder={t("新密码（至少 8 位）", "New password")}
          />
          <Input
            type="password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder={t("确认新密码", "Confirm password")}
          />
        </div>
        {confirmPassword && newPassword !== confirmPassword && (
          <p className="text-xs text-destructive">{t("两次输入的新密码不一致。", "New passwords do not match.")}</p>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={
            !currentPassword ||
            newPassword.length < 6 ||
            newPassword !== confirmPassword ||
            changePasswordMutation.isPending
          }
          onClick={() => changePasswordMutation.mutate()}
        >
          <Lock className="mr-1.5 h-3.5 w-3.5" />
          {t("更新密码", "Update Password")}
        </Button>
      </Section>

      <Section
        icon={<KeyRound className="h-4 w-4" />}
        title={t("API 令牌", "API tokens")}
        description={t("用于脚本、CLI 或第三方客户端的 Bearer 鉴权。", "Bearer tokens for scripts, CLI tools and third-party clients.")}
        bodyClassName="space-y-4"
      >
          <div className="flex gap-2">
            <Input value={tokenName} onChange={(e) => setTokenName(e.target.value)} placeholder={t("令牌备注名称（如 CLI Sync）", "Token name")} />
            <Button size="sm" onClick={() => createTokenMutation.mutate()} disabled={createTokenMutation.isPending}>
              <Plus className="mr-1.5 h-4 w-4" />
              {t("生成令牌", "Issue Token")}
            </Button>
          </div>

          {issuedToken && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs">
              <div className="min-w-0">
                <p className="font-semibold text-emerald-600 dark:text-emerald-400">
                  {t("请立即复制保存，完整令牌仅显示这一次：", "Copy now — shown once:")}
                </p>
                <p className="mt-1 truncate font-mono">{issuedToken}</p>
              </div>
              <CopyButton value={issuedToken} />
            </div>
          )}

          <div className="divide-y divide-border/60 rounded-xl border border-border/70">
            {(tokensQuery.data || []).length === 0 && (
              <p className="px-3 py-4 text-center text-xs text-muted-foreground">{t("还没有令牌", "No tokens yet")}</p>
            )}
            {(tokensQuery.data || []).map((tok) => (
              <div key={tok.id} className="flex items-center justify-between px-3 py-2.5 text-xs">
                <div>
                  <p className="font-medium">{tok.name || tok.token_prefix}</p>
                  <p className="font-mono text-[11px] text-muted-foreground">{tok.token_prefix}…</p>
                </div>
                <div className="flex items-center gap-2">
                  {tok.revoked_at ? (
                    <Badge variant="destructive">{t("已吊销", "Revoked")}</Badge>
                  ) : (
                    <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => revokeMutation.mutate(tok.id)}>
                      <Trash2 className="h-3.5 w-3.5 text-destructive" />
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
      </Section>

      <Section
        icon={<Link2 className="h-4 w-4" />}
        title={t("我的短链与分享链接", "My Short Links & Share Links")}
        description={t("集中管理所有已创建的短链（可修改自定义短码）与作品分享链接。", "Manage your short links (rename slugs) and active share links.")}
        bodyClassName="space-y-4"
      >
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">{t("短链 (/s/slug)", "Short Links")}</p>
          <div className="divide-y divide-border/60 rounded-xl border border-border/70">
            {(myShortLinksQuery.data || []).filter((l) => !l.revoked_at).length === 0 ? (
              <p className="px-3 py-4 text-center text-xs text-muted-foreground">{t("暂无有效短链", "No active short links")}</p>
            ) : (
              (myShortLinksQuery.data || [])
                .filter((l) => !l.revoked_at)
                .map((l) => {
                  const full = `${typeof window !== "undefined" ? window.location.origin : ""}/s/${l.slug}`;
                  const isEditing = editingShortId === l.id;
                  return (
                    <div key={l.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs">
                      <div className="min-w-0 flex-1">
                        {isEditing ? (
                          <div className="flex items-center gap-1.5">
                            <Input value={editingSlug} onChange={(e) => setEditingSlug(e.target.value)} className="h-7 w-44 font-mono text-xs" />
                            <Button
                              size="sm"
                              className="h-7 px-2 text-xs"
                              onClick={() => updateShortLinkMutation.mutate({ id: l.id, slug: editingSlug.trim() })}
                            >
                              {t("保存", "Save")}
                            </Button>
                            <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setEditingShortId(null)}>
                              {t("取消", "Cancel")}
                            </Button>
                          </div>
                        ) : (
                          <>
                            <a href={full} target="_blank" rel="noreferrer" className="font-mono font-medium text-primary hover:underline">
                              /s/{l.slug}
                            </a>
                            <span className="ml-2 text-muted-foreground">
                              →{" "}
                              <Link to="/asset/$key" params={{ key: l.asset_key }} className="hover:underline">
                                {l.asset_key}
                              </Link>{" "}
                              · {l.access_count} {t("次", "clicks")}
                            </span>
                          </>
                        )}
                      </div>
                      {!isEditing && (
                        <div className="flex items-center gap-1">
                          <CopyButton value={full} size="sm" variant="ghost" className="h-7 px-1.5" label="" copiedLabel="" />
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 px-1.5"
                            onClick={() => {
                              setEditingShortId(l.id);
                              setEditingSlug(l.slug);
                            }}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button size="sm" variant="ghost" className="h-7 px-1.5 text-destructive" onClick={() => revokeShortLinkMutation.mutate(l.id)}>
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      )}
                    </div>
                  );
                })
            )}
          </div>
        </div>

        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">{t("公开分享链接 (/share/...)", "Share Links")}</p>
          <div className="divide-y divide-border/60 rounded-xl border border-border/70">
            {(myShareLinksQuery.data || []).filter((l) => !l.revoked_at).length === 0 ? (
              <p className="px-3 py-4 text-center text-xs text-muted-foreground">{t("暂无有效分享链接", "No active share links")}</p>
            ) : (
              (myShareLinksQuery.data || [])
                .filter((l) => !l.revoked_at)
                .map((l) => (
                  <div key={l.id} className="flex items-center justify-between gap-2 px-3 py-2.5 text-xs">
                    <div className="min-w-0 truncate">
                      <span className="font-mono font-medium">{l.token_prefix}…</span>
                      {l.has_password && <Badge variant="warning" className="ml-1.5 px-1.5 py-0 text-[10px]">PWD</Badge>}
                      <span className="ml-2 text-muted-foreground">
                        <Link to="/asset/$key" params={{ key: l.asset_key }} className="hover:underline">
                          {l.asset_key}
                        </Link>{" "}
                        · {l.access_count}{l.max_uses > 0 ? `/${l.max_uses}` : ""} {t("次", "views")}
                      </span>
                    </div>
                    <Button size="sm" variant="ghost" className="h-7 px-2 text-destructive" onClick={() => revokeShareLinkMutation.mutate(l.id)}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ))
            )}
          </div>
        </div>
      </Section>

      <Section
        icon={<Code2 className="h-4 w-4" />}
        title={t("取图 API 与 OpenAPI 文档地址", "API & Direct Image Endpoints")}
        description={t("配合上方个人 API 令牌（Authorization: Bearer <token>）供脚本或第三方客户端调用。", "Use with your Bearer API token for scripts and headless clients.")}
        bodyClassName="space-y-2"
      >
        {[
          { label: t("OpenAPI 3.1 规范", "OpenAPI 3.1 Spec"), path: "/api/v1/openapi.json" },
          { label: t("随机图直出（横图）", "Random Landscape Image"), path: "/api/img/random?orientation=landscape" },
          { label: t("按标签随机图", "Random Image by Tag"), path: "/api/img/{tag}?variant=preview" },
          { label: t("作品列表检索", "Asset Search API"), path: "/api/v1/assets?q={query}&limit=40" },
          { label: t("作品原图 / 预览", "Asset File Endpoint"), path: "/api/v1/assets/{asset_key}/file?variant=original" },
        ].map((ep) => {
          const full = `${typeof window !== "undefined" ? window.location.origin : ""}${ep.path}`;
          return (
            <div key={ep.path} className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-xs">
              <div className="min-w-0">
                <p className="font-medium">{ep.label}</p>
                <p className="truncate font-mono text-[11px] text-muted-foreground">{full}</p>
              </div>
              <CopyButton value={full} size="sm" variant="ghost" className="h-7 shrink-0 px-2" label="" copiedLabel="" />
            </div>
          );
        })}
      </Section>
    </Page>
  );
}

function ToggleRow({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-3">
      <div>
        <p className="text-sm font-medium">{label}</p>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <Switch checked={checked} onCheckedChange={onChange} />
    </div>
  );
}
