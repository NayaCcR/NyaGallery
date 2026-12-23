import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Ban,
  Check,
  Copy,
  KeyRound,
  Plus,
  Ticket,
  UserCheck,
  UserPlus,
  UserX,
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
  useToast,
} from "@nayaccr/ui";
import { useAuth } from "@/components/providers/auth-provider";
import { useI18n } from "@/components/providers/locale-provider";
import { api, hasPermission } from "@/lib/api";
import type { InviteCodeItem, UserAdminItem } from "@/lib/types";

const ALL_ROLE_OPTIONS = [
  { value: "viewer", label: "viewer" },
  { value: "editor", label: "editor" },
  { value: "admin", label: "admin" },
  { value: "master", label: "master" },
];

export function AccountsPanel() {
  const { user: currentUser } = useAuth();
  const isMaster = hasPermission(currentUser, "master");
  const assignableRoleOptions = isMaster
    ? ALL_ROLE_OPTIONS
    : ALL_ROLE_OPTIONS.filter((opt) => opt.value !== "master");
  const { t } = useI18n();
  const { toast } = useToast();
  const qc = useQueryClient();

  // Create user state
  const [newUsername, setNewUsername] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newDisplay, setNewDisplay] = useState("");
  const [newRole, setNewRole] = useState("viewer");

  // Inline password reset state
  const [resetUserId, setResetUserId] = useState<string | null>(null);
  const [resetPassword, setResetPassword] = useState("");

  // Invite code creation state
  const [invRole, setInvRole] = useState("viewer");
  const [invMaxUses, setInvMaxUses] = useState("1");
  const [invExpireDays, setInvExpireDays] = useState("7");
  const [freshInvite, setFreshInvite] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const usersQuery = useQuery({
    queryKey: ["admin", "users"],
    queryFn: () => api.adminListUsers(),
  });
  const invitesQuery = useQuery({
    queryKey: ["admin", "invites"],
    queryFn: () => api.adminListInvites(),
  });

  const createUserMutation = useMutation({
    mutationFn: () =>
      api.adminCreateUser({
        username: newUsername.trim(),
        password: newPassword,
        role: newRole,
        display_name: newDisplay.trim() || undefined,
      }),
    onSuccess: (u) => {
      setNewUsername("");
      setNewPassword("");
      setNewDisplay("");
      void qc.invalidateQueries({ queryKey: ["admin", "users"] });
      toast({ variant: "success", title: t(`已创建用户 ${u.username}`, `User ${u.username} created`) });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const updateUserMutation = useMutation({
    mutationFn: ({
      id,
      patch,
    }: {
      id: string;
      patch: { role?: string; status?: string; password?: string };
    }) => api.adminUpdateUser(id, patch),
    onSuccess: (u) => {
      setResetUserId(null);
      setResetPassword("");
      void qc.invalidateQueries({ queryKey: ["admin", "users"] });
      toast({ variant: "success", title: t(`已更新用户 ${u.username}`, `Updated ${u.username}`) });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const createInviteMutation = useMutation({
    mutationFn: () =>
      api.adminCreateInvite({
        role: invRole,
        max_uses: Math.max(1, Number.parseInt(invMaxUses, 10) || 1),
        expire_days: Math.max(0, Number.parseInt(invExpireDays, 10) || 0),
      }),
    onSuccess: (res) => {
      setFreshInvite(res.code);
      setCopied(false);
      void qc.invalidateQueries({ queryKey: ["admin", "invites"] });
      toast({ variant: "success", title: t("邀请码已生成（仅显示一次）", "Invite code created") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const revokeInviteMutation = useMutation({
    mutationFn: (id: string) => api.adminRevokeInvite(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["admin", "invites"] });
      toast({ variant: "success", title: t("邀请码已吊销", "Invite code revoked") });
    },
    onError: (err) => toast({ variant: "error", title: String(err) }),
  });

  const copyInvite = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      toast({ variant: "success", title: t("已复制到剪贴板", "Copied to clipboard") });
    } catch {
      toast({ variant: "warning", title: t("请手动复制邀请码", "Please copy the invite code manually") });
    }
  };

  const inviteBadge = (inv: InviteCodeItem) => {
    if (inv.revoked_at) return <Badge variant="destructive">{t("已吊销", "Revoked")}</Badge>;
    if (inv.used_count >= inv.max_uses) return <Badge variant="secondary">{t("已用尽", "Exhausted")}</Badge>;
    if (inv.expires_at && new Date(inv.expires_at).getTime() < Date.now()) {
      return <Badge variant="warning">{t("已过期", "Expired")}</Badge>;
    }
    return <Badge variant="success">{t("有效", "Active")}</Badge>;
  };

  return (
    <div className="space-y-4">
      <Card className="border-border/80 bg-card/85">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <UserPlus className="h-4 w-4 text-primary" />
            {t("创建账号", "Create Account")}
          </CardTitle>
          <CardDescription>
            {t(
              "内置 RBAC 角色：viewer（仅浏览）、editor（上传与标注）、admin（运维管理）、master（最高主控，亦可通过 CLI 管理）。",
              "RBAC roles: viewer, editor, admin, and master (root, also manageable via CLI)."
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-4">
            <div className="min-w-0">
              <Input
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                placeholder={t("用户名", "Username")}
              />
            </div>
            <div className="min-w-0">
              <Input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder={t("初始密码（至少 8 位）", "Password (min 8 chars)")}
              />
            </div>
            <div className="min-w-0">
              <Input
                value={newDisplay}
                onChange={(e) => setNewDisplay(e.target.value)}
                placeholder={t("显示昵称（可选）", "Display name (optional)")}
              />
            </div>
            <div className="min-w-0">
              <SelectMenu
                ariaLabel={t("用户角色", "User role")}
                fullWidth
                value={newRole}
                onValueChange={setNewRole}
                options={assignableRoleOptions}
              />
            </div>
          </div>
          <div className="flex justify-end">
            <Button
              size="sm"
              onClick={() => createUserMutation.mutate()}
              disabled={!newUsername.trim() || newPassword.length < 8 || createUserMutation.isPending}
            >
              <Plus className="mr-1.5 h-3.5 w-3.5" />
              {t("创建用户", "Create User")}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card className="border-border/80 bg-card/85">
        <CardHeader>
          <CardTitle className="text-base">{t("账号列表与权限", "Accounts & Permissions")}</CardTitle>
          <CardDescription>
            {t(
              "系统自动保护最后一位活跃 master 与管理员账号，防止误降权或封禁导致锁死。",
              "The last active master/admin cannot be demoted or disabled."
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="divide-y divide-border/60 p-0">
          {(usersQuery.data || []).map((u: UserAdminItem) => {
            const lockedMaster = u.role === "master" && !isMaster;
            return (
              <div key={u.id} className="space-y-2 px-4 py-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-semibold">{u.username}</span>
                      {u.display_name && u.display_name !== u.username && (
                        <span className="text-muted-foreground">({u.display_name})</span>
                      )}
                      {u.role === "master" && <Badge variant="primary">master</Badge>}
                      {u.must_change_password && (
                        <Badge variant="warning">{t("待首次改密", "Must Change PW")}</Badge>
                      )}
                      <Badge variant={u.status === "active" ? "success" : "destructive"}>
                        {u.status === "active" ? t("正常", "Active") : t("已禁用", "Disabled")}
                      </Badge>
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      {t("创建于", "Created")} {u.created_at ? new Date(u.created_at).toLocaleString() : "-"}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="w-32 min-w-0">
                      <SelectMenu
                        ariaLabel={`${u.username} role`}
                        fullWidth
                        disabled={lockedMaster}
                        value={u.role}
                        onValueChange={(role) => updateUserMutation.mutate({ id: u.id, patch: { role } })}
                        options={lockedMaster ? ALL_ROLE_OPTIONS : assignableRoleOptions}
                      />
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 px-2.5 text-xs"
                      disabled={lockedMaster}
                      onClick={() => {
                        setResetUserId(resetUserId === u.id ? null : u.id);
                        setResetPassword("");
                      }}
                    >
                      <KeyRound className="mr-1 h-3.5 w-3.5" />
                      {t("重置密码", "Reset PW")}
                    </Button>
                    <Button
                      size="sm"
                      variant={u.status === "active" ? "ghost" : "outline"}
                      className="h-8 px-2.5 text-xs"
                      onClick={() =>
                        updateUserMutation.mutate({
                          id: u.id,
                          patch: { status: u.status === "active" ? "disabled" : "active" },
                        })
                      }
                      disabled={lockedMaster || updateUserMutation.isPending}
                    >
                    {u.status === "active" ? (
                      <>
                        <UserX className="mr-1 h-3.5 w-3.5 text-destructive" />
                        {t("禁用", "Disable")}
                      </>
                    ) : (
                      <>
                        <UserCheck className="mr-1 h-3.5 w-3.5 text-emerald-500" />
                        {t("启用", "Enable")}
                      </>
                    )}
                  </Button>
                </div>
              </div>

              {resetUserId === u.id && (
                <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/40 p-2">
                  <Input
                    type="password"
                    className="h-8 max-w-xs text-xs"
                    value={resetPassword}
                    onChange={(e) => setResetPassword(e.target.value)}
                    placeholder={t("输入新密码（至少 8 位）", "New password (min 8 chars)")}
                  />
                  <Button
                    size="sm"
                    className="h-8 text-xs"
                    disabled={resetPassword.length < 8 || updateUserMutation.isPending}
                    onClick={() =>
                      updateUserMutation.mutate({ id: u.id, patch: { password: resetPassword } })
                    }
                  >
                    {t("确认修改", "Save Password")}
                  </Button>
                </div>
              )}
            </div>
            );
          })}
        </CardContent>
      </Card>

      <Card className="border-border/80 bg-card/85">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Ticket className="h-4 w-4 text-primary" />
            {t("注册邀请码管理", "Registration Invite Codes")}
          </CardTitle>
          <CardDescription>
            {t(
              "当注册策略设为「仅邀请码」时，新用户需凭此处生成的 nyi_* 邀请码注册。",
              "Used when registration mode is set to invite-only."
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-4">
            <div className="min-w-0">
              <SelectMenu
                ariaLabel={t("授予角色", "Invite role")}
                fullWidth
                value={invRole}
                onValueChange={setInvRole}
                options={assignableRoleOptions}
              />
            </div>
            <div className="min-w-0">
              <Input
                type="number"
                min={1}
                value={invMaxUses}
                onChange={(e) => setInvMaxUses(e.target.value)}
                placeholder={t("最大使用次数", "Max uses")}
              />
            </div>
            <div className="min-w-0">
              <Input
                type="number"
                min={0}
                value={invExpireDays}
                onChange={(e) => setInvExpireDays(e.target.value)}
                placeholder={t("有效天数（0 永不过期）", "Expire days (0 = never)")}
              />
            </div>
            <Button
              size="sm"
              onClick={() => createInviteMutation.mutate()}
              disabled={createInviteMutation.isPending}
            >
              <Plus className="mr-1.5 h-3.5 w-3.5" />
              {t("生成邀请码", "Generate Invite")}
            </Button>
          </div>

          {freshInvite && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/40 bg-primary/10 px-3 py-2.5 text-xs">
              <div className="min-w-0">
                <p className="font-medium text-primary">
                  {t("新邀请码已生成（关闭后不可再次查看明文）：", "New invite code (shown once):")}
                </p>
                <p className="mt-0.5 break-all font-mono font-semibold">{freshInvite}</p>
              </div>
              <Button size="sm" variant="outline" onClick={() => void copyInvite(freshInvite)}>
                {copied ? <Check className="mr-1 h-3.5 w-3.5" /> : <Copy className="mr-1 h-3.5 w-3.5" />}
                {copied ? t("已复制", "Copied") : t("复制", "Copy")}
              </Button>
            </div>
          )}

          <div className="divide-y divide-border/60 rounded-lg border border-border/70">
            {(invitesQuery.data || []).length === 0 ? (
              <p className="p-4 text-center text-xs text-muted-foreground">
                {t("暂无邀请码记录", "No invite codes yet")}
              </p>
            ) : (
              (invitesQuery.data || []).map((inv) => (
                <div key={inv.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-muted-foreground">{inv.id.slice(0, 10)}</span>
                    <Badge variant="primary">{inv.role}</Badge>
                    {inviteBadge(inv)}
                    <span className="text-muted-foreground">
                      {t("已用", "Used")} {inv.used_count}/{inv.max_uses}
                    </span>
                    {inv.expires_at && (
                      <span className="text-[11px] text-muted-foreground">
                        · {t("到期", "Exp")} {new Date(inv.expires_at).toLocaleDateString()}
                      </span>
                    )}
                  </div>
                  {!inv.revoked_at && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs text-destructive"
                      onClick={() => revokeInviteMutation.mutate(inv.id)}
                      disabled={revokeInviteMutation.isPending}
                    >
                      <Ban className="mr-1 h-3.5 w-3.5" />
                      {t("吊销", "Revoke")}
                    </Button>
                  )}
                </div>
              ))
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
