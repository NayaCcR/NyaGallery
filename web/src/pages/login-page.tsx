import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowRight, Loader2, LogIn, UserPlus } from "lucide-react";
import { Button, Input, useToast } from "@nayaccr/ui";
import { useAuth } from "@/components/providers/auth-provider";
import { useI18n } from "@/components/providers/locale-provider";
import { api } from "@/lib/api";

export function LoginPage() {
  const { t, locale, setLocale } = useI18n();
  const { toast } = useToast();
  const { refresh, registrationMode, allowGuestView } = useAuth();
  const navigate = useNavigate();

  const [mode, setMode] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [loading, setLoading] = useState(false);

  const canRegister = registrationMode === "open" || registrationMode === "invite";

  const mosaicQuery = useQuery({
    queryKey: ["login", "mosaic"],
    queryFn: () => api.randomAssets(15),
    enabled: allowGuestView,
    retry: false,
    staleTime: Infinity,
  });
  const siteQuery = useQuery({ queryKey: ["site", "config"], queryFn: () => api.siteConfig(), retry: false, staleTime: 60_000 });
  const appName = siteQuery.data?.app_name || "NyaGallery";
  const mosaic = mosaicQuery.data?.items || [];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      if (mode === "login") {
        await api.login(username, password);
      } else {
        await api.register(username, password, inviteCode || undefined);
      }
      await refresh();
      toast({ variant: "success", title: mode === "login" ? t("登录成功", "Signed in") : t("注册成功", "Registered") });
      void navigate({ to: "/" });
    } catch (err) {
      toast({
        variant: "error",
        title: mode === "login" ? t("登录失败", "Sign in failed") : t("注册失败", "Registration failed"),
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="grid min-h-screen lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
      {/* Showcase */}
      <aside className="relative hidden overflow-hidden bg-muted lg:block">
        {mosaic.length > 0 ? (
          <div className="absolute -inset-10 grid rotate-[-6deg] grid-cols-3 gap-3 opacity-90">
            {[0, 1, 2].map((col) => (
              <div key={col} className="flex flex-col gap-3" style={{ transform: `translateY(${col === 1 ? -60 : col === 2 ? -20 : 0}px)` }}>
                {mosaic
                  .filter((_, i) => i % 3 === col)
                  .map((asset) => (
                    <img
                      key={asset.asset_key}
                      src={asset.thumb_api_url}
                      alt=""
                      className="w-full rounded-2xl object-cover shadow-lg"
                      style={{
                        aspectRatio: asset.width && asset.height ? `${asset.width} / ${asset.height}` : "3 / 4",
                      }}
                    />
                  ))}
              </div>
            ))}
          </div>
        ) : (
          <div
            className="absolute inset-0"
            style={{
              background:
                "radial-gradient(60% 50% at 20% 20%, hsl(var(--primary) / .45), transparent 70%), radial-gradient(50% 50% at 80% 70%, hsl(var(--nya-accent-secondary) / .4), transparent 70%), hsl(var(--muted))",
            }}
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/20 to-black/10" />
        <div className="absolute inset-x-0 bottom-0 space-y-3 p-10 text-white">
          <img src="/logo.png" alt="" className="h-12 w-12 rounded-2xl bg-white/90 p-1.5 shadow-lg" />
          <h2 className="text-3xl font-semibold tracking-tight">{appName}</h2>
          <p className="max-w-md text-sm leading-relaxed text-white/80">
            {t("收藏、整理与回顾你喜欢的每一张插画。", "Collect, organize and revisit every illustration you love.")}
          </p>
        </div>
      </aside>

      {/* Form */}
      <main className="relative flex items-center justify-center px-6 py-12">
        <button
          type="button"
          onClick={() => setLocale(locale === "zh-CN" ? "en-US" : "zh-CN")}
          className="absolute right-5 top-5 rounded-lg px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          {locale === "zh-CN" ? "English" : "中文"}
        </button>

        <div className="w-full max-w-sm space-y-7">
          <div className="space-y-2">
            <div className="flex items-center gap-2.5 lg:hidden">
              <img src="/logo.png" alt="" className="h-9 w-9" />
              <span className="text-lg font-semibold">{appName}</span>
            </div>
            <h1 className="text-2xl font-semibold tracking-tight">
              {mode === "login" ? t("欢迎回来", "Welcome back") : t("创建账号", "Create your account")}
            </h1>
            <p className="text-sm text-muted-foreground">
              {mode === "login"
                ? t("登录以管理你的插画收藏。", "Sign in to manage your collection.")
                : registrationMode === "invite"
                  ? t("需要管理员发放的邀请码。", "An invite code from an admin is required.")
                  : t("注册后即可同步偏好与收藏。", "Register to sync your preferences.")}
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-muted-foreground">{t("用户名", "Username")}</span>
              <Input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoFocus required />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-muted-foreground">{t("密码", "Password")}</span>
              <Input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={mode === "login" ? "current-password" : "new-password"}
                required
              />
            </label>
            {mode === "register" && registrationMode === "invite" && (
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-muted-foreground">{t("邀请码", "Invite code")}</span>
                <Input value={inviteCode} onChange={(e) => setInviteCode(e.target.value)} placeholder="nyi_…" className="font-mono" required />
              </label>
            )}
            <Button type="submit" className="h-10 w-full" disabled={loading}>
              {loading ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : mode === "login" ? (
                <LogIn className="mr-2 h-4 w-4" />
              ) : (
                <UserPlus className="mr-2 h-4 w-4" />
              )}
              {mode === "login" ? t("登录", "Sign in") : t("注册", "Register")}
            </Button>
          </form>

          <div className="space-y-3 text-center text-xs text-muted-foreground">
            {canRegister ? (
              <p>
                {mode === "login" ? t("还没有账号？", "No account yet?") : t("已经有账号了？", "Already have an account?")}{" "}
                <button
                  type="button"
                  className="font-medium text-primary underline-offset-4 hover:underline"
                  onClick={() => setMode(mode === "login" ? "register" : "login")}
                >
                  {mode === "login" ? t("注册", "Register") : t("登录", "Sign in")}
                </button>
              </p>
            ) : (
              <p>{t("当前未开放注册，请联系管理员创建账号。", "Registration is closed — ask an admin for an account.")}</p>
            )}
            {allowGuestView && (
              <Link to="/" className="inline-flex items-center gap-1 font-medium text-foreground/80 hover:text-foreground">
                {t("先随便看看", "Browse as guest")}
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
