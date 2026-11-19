"use client";

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { Copy, Globe, ImagePlus, KeyRound, LockKeyhole, Mail, RefreshCw, Save, Trash2, UserCircle2, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SelectMenu } from "@/components/ui/select-menu";
import { UserAvatar } from "@/components/ui/user-avatar";
import { EmptyLine } from "@/components/admin/admin-fields";
import { TokenList } from "@/components/admin/admin-operation-rows";
import { useAuth } from "@/components/providers/auth-provider";
import { useI18n } from "@/components/providers/locale-provider";
import { useToast } from "@/components/providers/toast-provider";
import { useSiteConfig } from "@/lib/hooks";
import { cn } from "@/lib/utils";
import { NyaApi } from "@/lib/api";
import type { ApiAddressesResponse, ApiTokenSummary, AvatarMode, Role, UserSummary } from "@/lib/types";

const ADMIN_CREATABLE_ROLES: Role[] = ["viewer", "editor", "admin"];
const DEVELOPER_CREATABLE_ROLES: Role[] = [...ADMIN_CREATABLE_ROLES, "developer"];

type NewUserDraft = {
  username: string;
  password: string;
  role: Role;
};

type PasswordDraft = {
  oldPassword: string;
  newPassword: string;
  confirmPassword: string;
};

type AdminAccountsPanelProps = {
  isAdmin: boolean;
  isDeveloper: boolean;
  currentUsername: string;
  busy: string | null;
  newUser: NewUserDraft;
  onNewUserChange: Dispatch<SetStateAction<NewUserDraft>>;
  onCreateUser: () => unknown;
  tokenTarget: string;
  onTokenTargetChange: (value: string) => void;
  tokenLabel: string;
  onTokenLabelChange: (value: string) => void;
  tokenScopes: string;
  onTokenScopesChange: (value: string) => void;
  issuedToken: string | null;
  apiTokens: ApiTokenSummary[];
  onLoadTokens: (username: string) => unknown;
  onIssueToken: (username: string) => unknown;
  onRevokeToken: (tokenId: number, username: string) => unknown;
  onUpdateTokenScopes: (tokenId: number, scopes: string[] | null) => unknown;
  passwordDraft: PasswordDraft;
  onPasswordDraftChange: Dispatch<SetStateAction<PasswordDraft>>;
  users: UserSummary[];
  userPasswordDrafts: Record<string, string>;
  onUserPasswordDraftsChange: Dispatch<SetStateAction<Record<string, string>>>;
  onChangePassword: () => unknown;
  onResetUserPassword: (username: string) => unknown;
};

export function AdminAccountsPanel({
  isAdmin,
  isDeveloper,
  currentUsername,
  busy,
  newUser,
  onNewUserChange,
  onCreateUser,
  tokenTarget,
  onTokenTargetChange,
  tokenLabel,
  onTokenLabelChange,
  tokenScopes,
  onTokenScopesChange,
  issuedToken,
  apiTokens,
  onLoadTokens,
  onIssueToken,
  onRevokeToken,
  onUpdateTokenScopes,
  passwordDraft,
  onPasswordDraftChange,
  users,
  userPasswordDrafts,
  onUserPasswordDraftsChange,
  onChangePassword,
  onResetUserPassword,
}: AdminAccountsPanelProps) {
  const { t } = useI18n();
  const { me, refreshMe } = useAuth();
  const toast = useToast();
  const siteConfig = useSiteConfig();
  const activeTokenTarget = isAdmin ? tokenTarget : currentUsername;
  const creatableRoles = isDeveloper ? DEVELOPER_CREATABLE_ROLES : ADMIN_CREATABLE_ROLES;
  const [apiAddresses, setApiAddresses] = useState<ApiAddressesResponse | null>(null);

  const [nickname, setNickname] = useState("");
  const [email, setEmail] = useState("");
  const [avatarMode, setAvatarMode] = useState<AvatarMode>("none");
  const [avatarCustomUrl, setAvatarCustomUrl] = useState("");
  const [profileBusy, setProfileBusy] = useState(false);
  const avatarFileInputRef = useRef<HTMLInputElement>(null);
  const emailInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!me) return;
    setNickname(me.nickname && me.nickname !== me.username ? me.nickname : "");
    setEmail(me.email ?? me.gravatar_email ?? "");
    setAvatarMode(me.avatar_mode ?? "none");
    setAvatarCustomUrl(me.avatar_custom_url ?? "");
  }, [me]);

  useEffect(() => {
    let active = true;
    NyaApi.apiAddresses().then((response) => { if (active) setApiAddresses(response); }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  const boundEmail = (me?.email ?? me?.gravatar_email ?? "").trim();
  const displayName = nickname.trim() || me?.nickname || currentUsername;
  const previewAvatarUrl =
    avatarMode === "custom"
      ? avatarCustomUrl.trim() || (me?.has_uploaded_avatar ? me?.avatar_url : null)
      : avatarMode === "gravatar"
        ? me?.avatar_mode === "gravatar" && email.trim() === boundEmail
          ? me?.avatar_url
          : null
        : null;

  const gravatarSourceLabel =
    siteConfig.data?.gravatar_source === "custom" && siteConfig.data?.gravatar_base_url
      ? t("admin.accounts.gravatarSourceCustom", { url: siteConfig.data.gravatar_base_url })
      : t("admin.accounts.gravatarSourceOfficial");

  async function saveProfile(overrideMode?: AvatarMode) {
    const nextMode = overrideMode ?? avatarMode;
    setProfileBusy(true);
    try {
      await NyaApi.updateMyProfile({
        nickname: nickname.trim(),
        email: email.trim(),
        avatar_mode: nextMode,
        avatar_custom_url: avatarCustomUrl.trim(),
      });
      if (overrideMode) setAvatarMode(overrideMode);
      refreshMe();
      toast.success(t("admin.accounts.profileSaved"));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("admin.accounts.profileSaveFailed"));
    } finally {
      setProfileBusy(false);
    }
  }

  async function uploadAvatarFile(file: File | null) {
    if (!file) return;
    setProfileBusy(true);
    try {
      const updated = await NyaApi.uploadMyAvatar(file);
      setAvatarMode(updated.avatar_mode);
      setAvatarCustomUrl(updated.avatar_custom_url);
      refreshMe();
      toast.success(t("admin.accounts.avatarUploaded"));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("admin.accounts.profileSaveFailed"));
    } finally {
      setProfileBusy(false);
      if (avatarFileInputRef.current) avatarFileInputRef.current.value = "";
    }
  }

  async function removeAvatar() {
    setProfileBusy(true);
    try {
      const updated = await NyaApi.deleteMyAvatar();
      setAvatarMode(updated.avatar_mode);
      setAvatarCustomUrl("");
      refreshMe();
      toast.success(t("admin.accounts.avatarRemoved"));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("admin.accounts.profileSaveFailed"));
    } finally {
      setProfileBusy(false);
    }
  }

  const showPasswordLabel = t("auth.showPassword");
  const hidePasswordLabel = t("auth.hidePassword");

  return (
    <>
      <section className="space-y-4 rounded-lg border border-border bg-card p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-medium">
              <UserCircle2 className="h-4 w-4" /> {t("admin.accounts.profileTitle")}
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">{t("admin.accounts.profileHint")}</p>
          </div>
          <Button size="sm" disabled={profileBusy} onClick={() => void saveProfile()}>
            <Save className="h-4 w-4" /> {t("admin.accounts.saveProfile")}
          </Button>
        </div>

        <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
          <div className="flex items-center gap-3.5 sm:flex-col sm:items-center sm:pt-1">
            <UserAvatar
              src={previewAvatarUrl}
              name={displayName}
              size="lg"
              className="ring-2 ring-primary/25 ring-offset-2 ring-offset-card"
            />
            <div className="min-w-0 sm:text-center">
              <div className="max-w-[11rem] truncate text-sm font-semibold">{displayName}</div>
              <div className="text-xs text-muted-foreground">@{currentUsername}</div>
            </div>
          </div>

          <div className="min-w-0 flex-1 space-y-4">
            <div className="grid gap-3 md:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="profile-nickname">{t("admin.accounts.nickname")}</Label>
                <Input
                  id="profile-nickname"
                  value={nickname}
                  maxLength={80}
                  onChange={(event) => setNickname(event.target.value)}
                  placeholder={currentUsername}
                />
                <p className="text-[11px] text-muted-foreground">{t("admin.accounts.nicknameHint")}</p>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="profile-email" className="inline-flex items-center gap-1.5">
                    <Mail className="h-3.5 w-3.5 text-muted-foreground" />
                    {t("admin.accounts.email")}
                  </Label>
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[10px] font-medium",
                      boundEmail
                        ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                        : "bg-muted text-muted-foreground"
                    )}
                  >
                    {boundEmail ? t("admin.accounts.emailBound") : t("admin.accounts.emailUnbound")}
                  </span>
                </div>
                <Input
                  ref={emailInputRef}
                  id="profile-email"
                  type="email"
                  value={email}
                  maxLength={255}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder={t("admin.accounts.emailPlaceholder")}
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11px] text-muted-foreground">{t("admin.accounts.emailHint")}</p>
                  {email.trim() && (
                    <button
                      type="button"
                      disabled={profileBusy}
                      onClick={() => void saveProfile("gravatar")}
                      className="inline-flex items-center gap-1 rounded-md border border-primary/35 bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary transition-colors hover:bg-primary/15 disabled:opacity-50"
                    >
                      <RefreshCw className="h-3 w-3" />
                      {t("admin.accounts.syncGravatarFromEmail")}
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <Label>{t("admin.accounts.avatarSource")}</Label>
              <div>
                <SegmentedControl
                  ariaLabel={t("admin.accounts.avatarSource")}
                  value={avatarMode}
                  onValueChange={setAvatarMode}
                  options={[
                    { value: "none", label: t("admin.accounts.avatarNone") },
                    { value: "gravatar", label: t("admin.accounts.avatarGravatar") },
                    { value: "custom", label: t("admin.accounts.avatarCustom") },
                  ]}
                />
              </div>

              {avatarMode === "gravatar" && (
                <div className="max-w-lg space-y-2 rounded-lg border border-border/75 bg-muted/30 p-3 pt-2.5 text-xs">
                  {email.trim() ? (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-foreground">
                        <Mail className="h-3.5 w-3.5 text-primary" />
                        {t("admin.accounts.gravatarUsingEmail", { email: email.trim() })}
                      </span>
                      {email.trim() !== boundEmail || me?.avatar_mode !== "gravatar" ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={profileBusy}
                          onClick={() => void saveProfile("gravatar")}
                        >
                          <RefreshCw className="h-3.5 w-3.5" /> {t("admin.accounts.syncGravatarNow")}
                        </Button>
                      ) : null}
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-amber-700 dark:text-amber-300">
                      <span>{t("admin.accounts.gravatarNeedEmail")}</span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => emailInputRef.current?.focus()}
                      >
                        {t("admin.accounts.bindEmailNow")}
                      </Button>
                    </div>
                  )}
                  <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <Globe className="h-3.5 w-3.5 shrink-0 text-primary/80" />
                    <span className="break-all">{gravatarSourceLabel}</span>
                  </p>
                </div>
              )}

              {avatarMode === "custom" && (
                <div className="max-w-md space-y-2.5 pt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      ref={avatarFileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      className="hidden"
                      onChange={(event) => void uploadAvatarFile(event.target.files?.[0] ?? null)}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={profileBusy}
                      onClick={() => avatarFileInputRef.current?.click()}
                    >
                      <ImagePlus className="h-4 w-4" /> {t("admin.accounts.uploadAvatar")}
                    </Button>
                    {(me?.has_uploaded_avatar || me?.avatar_custom_url) && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={profileBusy}
                        onClick={() => void removeAvatar()}
                      >
                        <Trash2 className="h-4 w-4" /> {t("admin.accounts.removeAvatar")}
                      </Button>
                    )}
                  </div>
                  <div className="space-y-1">
                    <Input
                      type="url"
                      value={avatarCustomUrl}
                      onChange={(event) => setAvatarCustomUrl(event.target.value)}
                      placeholder={t("admin.accounts.avatarCustomUrlPlaceholder")}
                    />
                    <p className="text-[11px] text-muted-foreground">{t("admin.accounts.avatarCustomHint")}</p>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      <section className="space-y-3 rounded-lg border border-border bg-card p-6 shadow-sm">
        <h2 className="flex items-center gap-2 text-sm font-medium">
          <KeyRound className="h-4 w-4" /> {t("admin.accounts.issueToken")}
        </h2>
        <div className="flex flex-wrap items-end gap-2">
          {isAdmin ? (
            <div className="grow space-y-1.5">
              <Label>{t("auth.username")}</Label>
              <Input value={tokenTarget} onChange={(e) => onTokenTargetChange(e.target.value)} />
            </div>
          ) : (
            <div className="grow space-y-1.5">
              <Label>{t("admin.accounts.currentUser")}</Label>
              <Input value={currentUsername} readOnly />
            </div>
          )}
          <div className="grow space-y-1.5">
            <Label>{t("admin.accounts.tokenLabel")}</Label>
            <Input value={tokenLabel} onChange={(e) => onTokenLabelChange(e.target.value)} placeholder={t("admin.accounts.tokenLabelPlaceholder")} />
          </div>
          <div className="grow space-y-1.5">
            <Label htmlFor="token-scopes">{t("admin.accounts.tokenScopes")}</Label>
            <Input id="token-scopes" value={tokenScopes} onChange={(event) => onTokenScopesChange(event.target.value)} placeholder="view, api" />
          </div>
          <Button variant="outline" disabled={busy === "token-list" || !activeTokenTarget} onClick={() => onLoadTokens(activeTokenTarget)}>
            {t("admin.accounts.viewExisting")}
          </Button>
          <Button disabled={busy === "token" || !activeTokenTarget} onClick={() => onIssueToken(activeTokenTarget)}>
            {t("admin.accounts.issue")}
          </Button>
        </div>
        {issuedToken && (
          <div className="space-y-1 rounded-md border border-border bg-muted p-3 text-xs">
            <p className="text-muted-foreground">{t("admin.accounts.saveTokenNow")}</p>
            <code className="block break-all font-mono">{issuedToken}</code>
          </div>
        )}
        <div className="space-y-2">
          <h3 className="text-xs font-medium uppercase text-muted-foreground">
            {isAdmin && tokenTarget && tokenTarget !== currentUsername
              ? t("admin.accounts.userTokens", { username: tokenTarget })
              : t("admin.accounts.currentTokens")}
          </h3>
          <TokenList tokens={apiTokens} busy={busy} onRevoke={(tokenId) => onRevokeToken(tokenId, activeTokenTarget)} onUpdateScopes={onUpdateTokenScopes} />
        </div>
      </section>

      {isAdmin && (
        <section className="space-y-3 rounded-lg border border-border bg-card p-6 shadow-sm">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            <UserPlus className="h-4 w-4" /> {t("admin.accounts.createUser")}
          </h2>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label>{t("auth.username")}</Label>
              <Input value={newUser.username} onChange={(e) => onNewUserChange((user) => ({ ...user, username: e.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <Label>{t("auth.password")}</Label>
              <Input
                type="password"
                showPasswordLabel={showPasswordLabel}
                hidePasswordLabel={hidePasswordLabel}
                value={newUser.password}
                onChange={(e) => onNewUserChange((user) => ({ ...user, password: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label>{t("admin.accounts.role")}</Label>
              <SelectMenu
                ariaLabel={t("admin.accounts.role")}
                value={newUser.role}
                align="start"
                fullWidth
                onValueChange={(next) => onNewUserChange((user) => ({ ...user, role: next as Role }))}
                options={creatableRoles.map((role) => ({ value: role, label: role }))}
              />
            </div>
          </div>
          {!isDeveloper && (
            <p className="text-xs text-muted-foreground">
              {t("admin.accounts.developerCreateHint")}
            </p>
          )}
          <Button size="sm" disabled={!newUser.username || !newUser.password || busy === "create-user"} onClick={onCreateUser}>
            {t("admin.accounts.create")}
          </Button>
        </section>
      )}

      <section className="space-y-3 rounded-lg border border-border bg-card p-6 shadow-sm">
        <h2 className="flex items-center gap-2 text-sm font-medium">
          <LockKeyhole className="h-4 w-4" /> {t("admin.accounts.resetPassword")}
        </h2>
        <div className="grid gap-3 md:grid-cols-3">
          <div className="space-y-1.5">
            <Label>{t("admin.accounts.oldPassword")}</Label>
            <Input
              type="password"
              autoComplete="current-password"
              showPasswordLabel={showPasswordLabel}
              hidePasswordLabel={hidePasswordLabel}
              value={passwordDraft.oldPassword}
              onChange={(e) => onPasswordDraftChange((draft) => ({ ...draft, oldPassword: e.target.value }))}
            />
          </div>
          <div className="space-y-1.5">
            <Label>{t("admin.accounts.newPassword")}</Label>
            <Input
              type="password"
              autoComplete="new-password"
              showPasswordLabel={showPasswordLabel}
              hidePasswordLabel={hidePasswordLabel}
              value={passwordDraft.newPassword}
              onChange={(e) => onPasswordDraftChange((draft) => ({ ...draft, newPassword: e.target.value }))}
            />
          </div>
          <div className="space-y-1.5">
            <Label>{t("admin.accounts.confirmPassword")}</Label>
            <Input
              type="password"
              autoComplete="new-password"
              showPasswordLabel={showPasswordLabel}
              hidePasswordLabel={hidePasswordLabel}
              value={passwordDraft.confirmPassword}
              onChange={(e) => onPasswordDraftChange((draft) => ({ ...draft, confirmPassword: e.target.value }))}
            />
          </div>
        </div>
        <Button
          size="sm"
          disabled={
            busy === "change-password" ||
            !passwordDraft.oldPassword ||
            !passwordDraft.newPassword ||
            passwordDraft.newPassword !== passwordDraft.confirmPassword
          }
          onClick={onChangePassword}
        >
          {t("admin.accounts.saveNewPassword")}
        </Button>
        {isAdmin && (
          <div className="space-y-2 border-t border-border pt-3">
            <div>
              <h3 className="text-xs font-medium uppercase text-muted-foreground">{t("admin.accounts.existingUsers")}</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                {t("admin.accounts.existingUsersHint")}
              </p>
            </div>
            {users.length === 0 ? (
              <EmptyLine text={t("admin.accounts.emptyUsers")} />
            ) : (
              <div className="overflow-hidden rounded-lg border border-border text-xs">
                {users.map((user) => {
                  const isAdminUser = user.role === "admin" || user.role === "developer";
                  const passwordValue = userPasswordDrafts[user.username] ?? "";
                  const busyKey = `user-password-${user.username}`;
                  const userDisplayName = user.nickname || user.username;
                  return (
                    <div
                      key={user.id}
                      className="grid gap-2 border-b border-border p-3 last:border-b-0 sm:grid-cols-[minmax(0,1fr)_90px_minmax(180px,260px)_auto] sm:items-center"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <UserAvatar src={user.avatar_url} name={userDisplayName} size="sm" />
                        <div className="min-w-0">
                          <div className="truncate font-medium">
                            {userDisplayName}
                            {user.nickname && user.nickname !== user.username && (
                              <span className="ml-1.5 font-normal text-muted-foreground">@{user.username}</span>
                            )}
                          </div>
                          <div className="truncate text-muted-foreground">
                            ID {user.id}
                            {user.email ? ` · ${user.email}` : ""}
                          </div>
                        </div>
                      </div>
                      <span
                        className={cn(
                          "w-fit rounded-full px-2 py-0.5 font-medium",
                          isAdminUser
                            ? "bg-amber-500/10 text-amber-700 dark:text-amber-300"
                            : "bg-muted text-muted-foreground"
                        )}
                      >
                        {user.role}
                      </span>
                      {isAdminUser ? (
                        <div className="text-muted-foreground sm:col-span-2">
                          {t("admin.accounts.privilegedPasswordHint")}
                        </div>
                      ) : (
                        <>
                          <Input
                            type="password"
                            autoComplete="new-password"
                            showPasswordLabel={showPasswordLabel}
                            hidePasswordLabel={hidePasswordLabel}
                            value={passwordValue}
                            onChange={(e) =>
                              onUserPasswordDraftsChange((drafts) => ({
                                ...drafts,
                                [user.username]: e.target.value,
                              }))
                            }
                            placeholder={t("admin.accounts.newPassword")}
                          />
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={!passwordValue || busy === busyKey}
                            onClick={() => onResetUserPassword(user.username)}
                          >
                            {t("admin.accounts.reset")}
                          </Button>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>

      {apiAddresses && (
        <section className="animate-fade-up space-y-3 rounded-lg border border-border bg-card p-6 shadow-sm">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            <KeyRound className="h-4 w-4" /> {t("admin.accounts.apiAddresses")}
          </h2>
          <p className="text-xs text-muted-foreground">{t("admin.accounts.apiAddressesHint")}</p>
          <div className="space-y-2">
            {(["metadata", "preview", "thumb", "original", "short_link_create"] as const).map((key) => (
              <div key={key} className="flex items-center gap-2">
                <code className="min-w-0 flex-1 overflow-x-auto rounded border border-border bg-muted/30 px-2 py-1 text-xs">
                  {apiAddresses[key]}
                </code>
                <Button
                  variant="ghost"
                  size="icon"
                  title={t("admin.accounts.copyAddress")}
                  onClick={() => void navigator.clipboard?.writeText(apiAddresses[key])}
                >
                  <Copy className="h-4 w-4" />
                </Button>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
