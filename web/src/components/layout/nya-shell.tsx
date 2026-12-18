import { useCallback, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import {
  Bell,
  BookOpen,
  CalendarClock,
  CheckCheck,
  FileText,
  FolderHeart,
  Globe,
  Images,
  Library,
  LogIn,
  LogOut,
  MessageSquareText,
  Settings,
  Shield,
  Tags,
  Upload,
  Users,
} from "lucide-react";
import {
  Button,
  FloatingPanel,
  ThemePopover,
  type DeckWorkspaceLabels,
  type ThemePopoverLabels,
} from "@nayaccr/ui";
import { usePaneRenderer } from "@/components/layout/embedded-pane-context";
import { NyaAppShell } from "@/components/layout/shell/app-shell";
import type { ShellNavGroup, ShellNavItem } from "@/components/layout/shell/nav-model";
import { SiteFooter } from "@/components/layout/site-footer";
import { useAuth } from "@/components/providers/auth-provider";
import { useI18n } from "@/components/providers/locale-provider";
import { useAdminSections } from "@/lib/admin-sections";
import { api, hasPermission } from "@/lib/api";
import { formatDate } from "@/lib/utils";

export function useThemePopoverLabels(): ThemePopoverLabels {
  const { locale } = useI18n();
  return useMemo<ThemePopoverLabels>(() => {
    if (locale === "en-US") {
      return {
        trigger: "Appearance & palette",
        modeSection: "Appearance",
        paletteSection: "Color palette",
        modes: { light: "Light", dark: "Dark", system: "System" },
        accents: {
          cyan: "Glacier",
          rose: "Sakura",
          violet: "Violet",
          emerald: "Forest",
          amber: "Amber",
          graphite: "Graphite",
        },
      };
    }
    return {
      trigger: "外观与主题配色",
      modeSection: "外观模式",
      paletteSection: "主题配色",
      modes: { light: "浅色", dark: "深色", system: "跟随系统" },
      accents: {
        cyan: "冰川青",
        rose: "樱花粉",
        violet: "星云紫",
        emerald: "森系绿",
        amber: "琥珀金",
        graphite: "石墨灰",
      },
    };
  }, [locale]);
}

export function NyaGalleryShell({ children }: { children: React.ReactNode }) {
  const { user, logout } = useAuth();
  const { locale, setLocale, t } = useI18n();
  const themeLabels = useThemePopoverLabels();
  const paneRenderer = usePaneRenderer();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [notifOpen, setNotifOpen] = useState(false);
  const notifRef = useRef<HTMLDivElement>(null);

  const siteQuery = useQuery({
    queryKey: ["site", "config"],
    queryFn: () => api.siteConfig(),
    staleTime: 60_000,
    retry: false,
  });
  const notifQuery = useQuery({
    queryKey: ["notifications"],
    queryFn: () => api.listNotifications(25),
    enabled: Boolean(user),
    refetchInterval: 45_000,
    retry: false,
  });
  const markReadMutation = useMutation({
    mutationFn: (id?: string) => api.markNotificationsRead(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["notifications"] });
    },
  });

  const closeNotif = useCallback(() => setNotifOpen(false), []);

  const unreadCount = notifQuery.data?.unread ?? 0;
  const appName = siteQuery.data?.app_name || "NyaGallery";
  const icpBeian = siteQuery.data?.icp_beian || "";

  const deckLabels = useMemo<DeckWorkspaceLabels>(() => {
    if (locale === "en-US") {
      return {
        defaultSpaceName: (idx) => `Space ${idx}`,
        newSpace: "New Space",
        renameSpace: "Double-click or type to rename space",
        closeSpace: "Close space tab",
        windowManager: "Windows",
        windowManagerEmpty: "No open windows in this space yet",
        tileWindows: "Tile Grid",
        minimizeAll: "Minimize All",
        closeAllWindows: "Clear Space",
        newTab: "New tab in window",
        closeTab: "Close tab",
        splitSideBySide: "Split",
        exitSplit: "Unsplit",
        detachTabToWindow: "Detach tab to new window",
        closeSplitPane: "Close split view",
        resizeSplit: "Resize split ratio",
        resizeSnapGroup: "Drag to resize both snapped windows",
        moveToSpace: "Move to",
        focusWindow: "Focus",
        minimizeWindow: "Minimize",
        restoreWindow: "Restore",
        maximizeWindow: "Maximize",
        unmaximizeWindow: "Restore size",
        closeWindow: "Close window",
        backHistory: "Back",
        forwardHistory: "Forward",
        switchRoute: "Switch page",
        openInNewWindow: "Window",
        openInWindowTab: "Add Tab",
        blankCanvasHint:
          "Blank Deck space — select any view from Sidebar / Dock or press ⌘K to open floating gallery panes.",
      };
    }
    return {
      defaultSpaceName: (idx) => `工作区 ${idx}`,
      newSpace: "新建工作区",
      renameSpace: "重命名工作区",
      closeSpace: "关闭工作区",
      windowManager: "窗口管理",
      windowManagerEmpty: "当前工作区暂无打开的窗口",
      tileWindows: "网格平铺",
      minimizeAll: "全部最小化",
      closeAllWindows: "清空窗口",
      newTab: "窗内新建标签页",
      closeTab: "关闭标签页",
      splitSideBySide: "并排分栏",
      exitSplit: "取消并排",
      detachTabToWindow: "拆出独立浮窗",
      closeSplitPane: "关闭右侧分栏",
      resizeSplit: "调整分栏比例",
      resizeSnapGroup: "调整左右贴靠窗口宽窄",
      moveToSpace: "移至工作区",
      focusWindow: "聚焦",
      minimizeWindow: "最小化",
      restoreWindow: "恢复",
      maximizeWindow: "最大化",
      unmaximizeWindow: "还原大小",
      closeWindow: "关闭窗口",
      backHistory: "后退",
      forwardHistory: "前进",
      switchRoute: "切换页面",
      openInNewWindow: "新浮窗",
      openInWindowTab: "并入标签",
      blankCanvasHint:
        "空白 Deck 工作区 — 点击侧边栏 / 底部工作坞图标，或按 ⌘K 打开瀑布流、详情页与标签管理浮窗",
    };
  }, [locale]);

  const adminSections = useAdminSections();
  const shellGroups = useMemo<ShellNavGroup[]>(() => {
    const browse: ShellNavGroup = {
      id: "browse",
      label: t("浏览与归档", "Browse"),
      items: [
        {
          href: "/",
          label: t("画廊", "Gallery"),
          description: t("按标签检索与排序浏览作品", "Browse works by tags and sort order"),
          icon: <Images className="h-4 w-4" />,
          dock: true,
        },
        {
          href: "/timeline",
          label: t("时间线", "Timeline"),
          description: t("按日 / 月 / 年回顾作品", "Revisit works by day, month or year"),
          icon: <CalendarClock className="h-4 w-4" />,
          dock: true,
        },
        {
          href: "/posts",
          label: t("帖子", "Posts"),
          description: t("X / Misskey / FANBOX 图文动态", "Creator posts from X, Misskey & FANBOX"),
          icon: <MessageSquareText className="h-4 w-4" />,
          dock: true,
        },
        {
          href: "/texts",
          label: t("文本", "Texts"),
          description: t("归档的 Markdown 与纯文本笔记", "Archived Markdown & plain-text notes"),
          icon: <FileText className="h-4 w-4" />,
        },
        {
          href: "/entities",
          label: t("实体", "Entities"),
          description: t("画师 / 角色 / 系列", "Artists, characters & series"),
          icon: <Users className="h-4 w-4" />,
          dock: true,
        },
        {
          href: "/tags",
          label: t("标签", "Tags"),
          description: t("别名、蕴含关系与使用热度", "Aliases, implications & usage"),
          icon: <Tags className="h-4 w-4" />,
          dock: true,
        },
        {
          href: "/folders",
          label: t("虚拟目录", "Folders"),
          description: t("保存的标签查询", "Saved tag queries"),
          icon: <FolderHeart className="h-4 w-4" />,
        },
        {
          href: "/albums",
          label: t("共享相册", "Albums & Groups"),
          description: t("协作相册、群组权限与公开合集", "Shared albums, groups & ACLs"),
          icon: <Library className="h-4 w-4" />,
        },
        {
          href: "/faq",
          label: t("帮助文档", "Help & FAQ"),
          description: t("检索语法、随机图 API 与快捷键", "Search syntax, random image API & shortcuts"),
          icon: <BookOpen className="h-4 w-4" />,
        },
      ],
    };

    const manageItems: ShellNavItem[] = [];
    if (hasPermission(user, "upload")) {
      manageItems.push({
        href: "/upload",
        label: t("上传", "Upload"),
        description: t("上传文件、链接导入与站点抓取", "Upload files, import links & scrape sites"),
        icon: <Upload className="h-4 w-4" />,
        dock: true,
      });
    }
    if (user) {
      manageItems.push({
        href: "/settings",
        label: t("设置", "Settings"),
        description: t("内容偏好与 API 令牌", "Content preferences & API tokens"),
        icon: <Settings className="h-4 w-4" />,
      });
    }
    if (hasPermission(user, "admin")) {
      manageItems.push({
        href: "/admin",
        label: t("管理后台", "Admin"),
        description: t("存储、插件、账号与安全", "Storage, plugins, accounts & security"),
        icon: <Shield className="h-4 w-4" />,
        dock: true,
        onPrefetch: () => {
          void queryClient.prefetchQuery({
            queryKey: ["admin", "stats"],
            queryFn: () => api.stats(),
            staleTime: 15_000,
          });
        },
        children: adminSections.map((section) => ({
          href: section.href,
          label: section.label,
          description: section.description,
          icon: section.icon,
          group: section.group,
          exact: section.id === "overview",
        })),
      });
    }

    const groups: ShellNavGroup[] = [browse];
    if (manageItems.length > 0) {
      groups.push({
        id: "workspace",
        label: t("工作台与管理", "Workspace"),
        items: manageItems,
      });
    }
    return groups;
  }, [adminSections, t, user]);

  return (
    <NyaAppShell
      branding={{
        appName,
        subtitle: t("插画收藏与归档", "Illustration Archive"),
        logoUrl: "/logo.png",
        logoFallback: appName.slice(0, 1).toUpperCase() || "N",
      }}
      groups={shellGroups}
      pathname={location.pathname}
      defaultLayout="dock"
      allowedLayouts={["dock", "sidebar", "topbar"]}
      renderPane={paneRenderer}
      deckLabels={deckLabels}
      onNavigate={(href) => void navigate({ to: href as "/" })}
      renderLink={({ href, children: linkChildren, ...rest }) => (
        <Link to={href as "/"} {...rest}>
          {linkChildren}
        </Link>
      )}
      actions={
        <div className="flex items-center gap-1.5 rounded-xl border border-border/80 bg-muted/45 p-1 shadow-sm">
          <ThemePopover labels={themeLabels} />
          <Button
            variant="ghost"
            size="sm"
            className="h-8 px-2 text-xs"
            onClick={() => setLocale(locale === "zh-CN" ? "en-US" : "zh-CN")}
            title={t("切换语言", "Switch language")}
          >
            <Globe className="mr-1 h-3.5 w-3.5" />
            {locale === "zh-CN" ? "中" : "EN"}
          </Button>
          {user ? (
            <div className="flex items-center gap-1 pl-0.5">
              <div ref={notifRef} className="relative">
                <Button
                  variant="ghost"
                  size="sm"
                  className="relative h-8 w-8 p-0"
                  onClick={() => setNotifOpen((v) => !v)}
                  title={t("通知中心", "Notifications")}
                >
                  <Bell className="h-3.5 w-3.5" />
                  {unreadCount > 0 && (
                    <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-primary ring-2 ring-card" />
                  )}
                </Button>
                <FloatingPanel
                  open={notifOpen}
                  anchorRef={notifRef}
                  onClose={closeNotif}
                  align="end"
                  sideOffset={8}
                  minWidth={320}
                  maxWidth={340}
                  role="dialog"
                  ariaLabel={t("通知中心", "Notifications")}
                  className="animate-nya-pop-in w-80 overflow-hidden rounded-2xl border border-border/80 bg-card/98 shadow-xl backdrop-blur-md"
                >
                  <div className="flex items-center justify-between border-b border-border/70 px-3.5 py-2.5">
                    <span className="text-xs font-semibold">
                      {t("通知", "Notifications")}
                      {unreadCount > 0 ? ` (${unreadCount})` : ""}
                    </span>
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        onClick={() => markReadMutation.mutate(undefined)}
                        className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
                      >
                        <CheckCheck className="h-3 w-3" />
                        {t("全部已读", "Mark all read")}
                      </button>
                    )}
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-border/50">
                    {(notifQuery.data?.items || []).length === 0 ? (
                      <div className="px-4 py-8 text-center text-xs text-muted-foreground">
                        {t("暂无通知", "No notifications yet")}
                      </div>
                    ) : (
                      (notifQuery.data?.items || []).map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          onClick={() => {
                            if (!n.read_at) markReadMutation.mutate(n.id);
                            setNotifOpen(false);
                            if (n.link) {
                              void navigate({ to: n.link as "/" });
                            }
                          }}
                          className={`flex w-full flex-col gap-0.5 px-3.5 py-2.5 text-left transition-colors hover:bg-muted/45 ${
                            !n.read_at ? "bg-primary/5" : ""
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-medium text-foreground">
                              {n.title}
                            </span>
                            {!n.read_at && (
                              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
                            )}
                          </div>
                          {n.body && (
                            <p className="line-clamp-2 text-[11px] text-muted-foreground">
                              {n.body}
                            </p>
                          )}
                          <span className="text-[10px] text-muted-foreground/75">
                            {formatDate(n.created_at)}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </FloatingPanel>
              </div>

              <Link
                to="/settings"
                className="flex items-center gap-1.5 rounded-lg px-1.5 py-1 transition-colors hover:bg-muted/60"
                title={t("个人资料与设置", "Profile & Settings")}
              >
                {user.avatar_url ? (
                  <img
                    src={user.avatar_url}
                    alt={user.display_name || user.username}
                    className="h-6 w-6 rounded-full object-cover ring-1 ring-border/80"
                  />
                ) : (
                  <span className="grid h-6 w-6 place-items-center rounded-full bg-primary/15 text-[11px] font-semibold text-primary">
                    {(user.display_name || user.username).slice(0, 1).toUpperCase()}
                  </span>
                )}
                <span className="hidden max-w-[100px] truncate text-xs font-medium text-foreground/85 sm:inline">
                  {user.display_name || user.username}
                </span>
              </Link>
              <Button
                variant="ghost"
                size="sm"
                className="h-8 px-2 text-xs"
                onClick={() => void logout().then(() => navigate({ to: "/login" }))}
                title={t("退出登录", "Sign out")}
              >
                <LogOut className="h-3.5 w-3.5" />
              </Button>
            </div>
          ) : (
            <Link to="/login">
              <Button variant="ghost" size="sm" className="h-8 px-2.5 text-xs">
                <LogIn className="mr-1 h-3.5 w-3.5" />
                {t("登录", "Sign in")}
              </Button>
            </Link>
          )}
        </div>
      }
      footer={<SiteFooter appName={appName} icpBeian={icpBeian || null} />}
      labels={{
        workspace: t("工作台", "Workspace"),
        collapseSidebar: t("收起侧边栏", "Collapse sidebar"),
        expandSidebar: t("展开侧边栏", "Expand sidebar"),
        openNavigation: t("打开导航", "Open navigation"),
        closeNavigation: t("关闭", "Close"),
        openDirectory: t("目录", "Directory"),
        directoryTitle: t("快速跳转", "Quick Navigation"),
        directorySearchPlaceholder: t("搜索页面名称（方向键选择，回车直达）…", "Search pages..."),
        directoryEmpty: t("没有匹配的页面", "No matching pages"),
        backToTop: t("回到顶部", "Back to top"),
        layoutModeLabel: t("布局风格", "Layout"),
        layoutNames: {
          sidebar: t("侧边栏", "Sidebar"),
          topbar: t("顶栏", "Topbar"),
          dock: t("底部工作坞", "Floating Dock"),
        },
        toggleSubmenu: t("展开 / 收起子菜单", "Toggle sub-menu"),
        submenuOpen: t("进入", "Open"),
        submenuHint: t(
          "轻点直接进入；桌面端悬停或右键、移动端长按后滑动松手即可直达子项",
          "Tap to open directly; hover or right-click on desktop, press-and-slide on mobile"
        ),
        dockItemHint: t("悬停 / 长按滑动 / 右键展开子菜单", "Hover, press-and-slide, or right-click for sub-menu"),
      }}
    >
      {children}
    </NyaAppShell>
  );
}
