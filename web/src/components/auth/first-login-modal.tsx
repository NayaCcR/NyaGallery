import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { KeyRound, Loader2, LogOut, ShieldAlert } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  useToast,
} from "@nayaccr/ui";
import { useAuth } from "@/components/providers/auth-provider";
import { useI18n } from "@/components/providers/locale-provider";
import { api } from "@/lib/api";

const USERNAME_RE = /^[A-Za-z0-9._-]{3,64}$/;

export function FirstLoginGuard() {
  const { user, authenticated, refresh, logout } = useAuth();
  const { t } = useI18n();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [newUsername, setNewUsername] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [errorText, setErrorText] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const open = authenticated && Boolean(user?.must_change_password);

  useEffect(() => {
    if (!open) {
      setNewUsername("");
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setErrorText("");
    }
  }, [open]);

  if (!open || !user) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorText("");

    const trimmedUser = newUsername.trim();
    if (trimmedUser && !USERNAME_RE.test(trimmedUser)) {
      setErrorText(
        t(
          "用户名需为 3–64 位，仅支持字母、数字、点、下划线和连字符。",
          "Username must be 3–64 chars (letters, digits, dot, underscore, or hyphen)."
        )
      );
      return;
    }
    if (newPassword.length < 8) {
      setErrorText(t("新密码长度不能少于 8 位。", "New password must be at least 8 characters."));
      return;
    }
    if (newPassword === currentPassword) {
      setErrorText(
        t("新密码不能与初始密码相同，请设置一个新密码。", "New password must differ from the initial password.")
      );
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorText(t("两次输入的新密码不一致。", "New password and confirmation do not match."));
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.changePassword(currentPassword, newPassword, trimmedUser || undefined);
      await refresh();
      await queryClient.invalidateQueries();
      const finalUsername = res.user?.username || (trimmedUser || user.username);
      toast({
        variant: "success",
        title: t("账号安全初始化完成", "Credentials updated"),
        description:
          finalUsername !== user.username
            ? t(
                `密码已更新，用户名已更改为 ${finalUsername}。`,
                `Password updated and username changed to ${finalUsername}.`
              )
            : t("密码已更新，现在可以正常使用系统。", "Password updated. You can now use the gallery."),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorText(msg);
      toast({
        variant: "error",
        title: t("修改失败", "Update failed"),
        description: msg,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogout = async () => {
    try {
      await logout();
      window.location.href = "/login";
    } catch {
      window.location.href = "/login";
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="first-login-guard-title"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-background/85 p-4 backdrop-blur-md"
    >
      <Card className="w-full max-w-md border-border/80 bg-card/95 shadow-2xl">
        <CardHeader className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-amber-600 dark:text-amber-400">
              <ShieldAlert className="h-5 w-5" />
              <span className="text-xs font-semibold uppercase tracking-wider">
                {t("首次登录安全验证", "First-Login Security Setup")}
              </span>
            </div>
            <Badge variant="primary">{user.role}</Badge>
          </div>
          <CardTitle id="first-login-guard-title" className="text-xl">
            {t("请修改初始密码", "Change Initial Password")}
          </CardTitle>
          <CardDescription>
            {t(
              `当前登录账号为 ${user.username}。为保障系统安全，首次登录必须设置新密码；你也可以在此顺便修改用户名（可选）。`,
              `Signed in as ${user.username}. For security, you must set a new password on first login. Changing your username is optional.`
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            {/* Optional username — deliberately NO asterisk (*) */}
            <div className="space-y-1.5">
              <label htmlFor="first-login-username" className="block text-xs font-medium text-foreground">
                {t("新用户名（可选）", "New Username (optional)")}
              </label>
              <Input
                id="first-login-username"
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                autoComplete="username"
                placeholder={t(
                  `留空保持当前用户名：${user.username}`,
                  `Leave blank to keep "${user.username}"`
                )}
              />
              <p className="text-[11px] text-muted-foreground">
                {t(
                  "不填写则继续使用当前用户名；修改时需 3–64 位（字母、数字、.、_、-）。",
                  "Leave blank to keep your current username; 3–64 chars (letters, digits, ., _, -)."
                )}
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="first-login-current-pw" className="block text-xs font-medium text-foreground">
                {t("当前密码", "Current Password")}
                <span className="ml-0.5 text-destructive" aria-hidden="true">
                  *
                </span>
              </label>
              <Input
                id="first-login-current-pw"
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                autoComplete="current-password"
                placeholder={t("输入 OOBE 生成的初始密码", "Enter the initial password")}
                autoFocus
                required
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="first-login-new-pw" className="block text-xs font-medium text-foreground">
                {t("新密码", "New Password")}
                <span className="ml-0.5 text-destructive" aria-hidden="true">
                  *
                </span>
              </label>
              <Input
                id="first-login-new-pw"
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                autoComplete="new-password"
                placeholder={t("至少 8 位，且与初始密码不同", "At least 8 chars, different from initial")}
                minLength={8}
                required
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="first-login-confirm-pw" className="block text-xs font-medium text-foreground">
                {t("确认新密码", "Confirm New Password")}
                <span className="ml-0.5 text-destructive" aria-hidden="true">
                  *
                </span>
              </label>
              <Input
                id="first-login-confirm-pw"
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                autoComplete="new-password"
                placeholder={t("再次输入新密码", "Re-enter new password")}
                minLength={8}
                required
              />
            </div>

            {errorText && (
              <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {errorText}
              </div>
            )}

            <div className="flex items-center justify-between gap-2 pt-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void handleLogout()}
                disabled={submitting}
              >
                <LogOut className="mr-1.5 h-3.5 w-3.5" />
                {t("退出登录", "Sign out")}
              </Button>
              <Button type="submit" disabled={submitting}>
                {submitting ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <KeyRound className="mr-2 h-4 w-4" />
                )}
                {t("保存并继续", "Save & Continue")}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
