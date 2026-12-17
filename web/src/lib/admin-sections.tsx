import { useMemo, type ReactNode } from "react";
import {
  Cloud,
  Film,
  FolderInput,
  FolderSync,
  LayoutDashboard,
  Plug,
  ScrollText,
  Shield,
  Trash2,
  UserCog,
} from "lucide-react";
import { useI18n } from "@/components/providers/locale-provider";

export const ADMIN_SECTION_IDS = [
  "overview",
  "storage",
  "transcode",
  "watch",
  "import",
  "trash",
  "plugins",
  "accounts",
  "security",
  "logs",
] as const;

export type AdminSectionId = (typeof ADMIN_SECTION_IDS)[number];

export interface AdminSectionMeta {
  id: AdminSectionId;
  href: string;
  label: string;
  description: string;
  group: string;
  icon: ReactNode;
}

export function isAdminSectionId(value: string | undefined | null): value is AdminSectionId {
  return Boolean(value && (ADMIN_SECTION_IDS as readonly string[]).includes(value));
}

export function adminSectionHref(id: AdminSectionId): string {
  return id === "overview" ? "/admin" : `/admin/${id}`;
}

/** Single source of truth for admin sub-pages: sidebar children, dock sub-menu and in-page section rail. */
export function useAdminSections(): AdminSectionMeta[] {
  const { t } = useI18n();
  return useMemo(() => {
    const gOverview = t("总览", "Overview");
    const gContent = t("内容与存储", "Content & Storage");
    const gSystem = t("扩展与账号", "Extensions & Accounts");
    const icon = "h-4 w-4";
    const items: Array<Omit<AdminSectionMeta, "href">> = [
      {
        id: "overview",
        label: t("概览与维护", "Overview"),
        description: t("统计、索引重建与完整性校验", "Stats, index rebuild & archive verification"),
        group: gOverview,
        icon: <LayoutDashboard className={icon} />,
      },
      {
        id: "storage",
        label: t("存储策略", "Storage"),
        description: t("本地 / S3 / WebDAV 等存储后端", "Local, S3, WebDAV and other backends"),
        group: gContent,
        icon: <Cloud className={icon} />,
      },
      {
        id: "transcode",
        label: t("转码队列", "Transcode"),
        description: t("FFmpeg 预览与缩略图任务", "FFmpeg preview & thumbnail jobs"),
        group: gContent,
        icon: <Film className={icon} />,
      },
      {
        id: "watch",
        label: t("目录监听", "Watch Folders"),
        description: t("自动导入本地收件目录", "Auto-import local inbox folders"),
        group: gContent,
        icon: <FolderSync className={icon} />,
      },
      {
        id: "import",
        label: t("批量迁移", "Migration"),
        description: t("从远端存储或旧库批量导入", "Bulk import from remote storage or legacy data"),
        group: gContent,
        icon: <FolderInput className={icon} />,
      },
      {
        id: "trash",
        label: t("回收站", "Trash"),
        description: t("恢复或彻底删除作品", "Restore or permanently purge assets"),
        group: gContent,
        icon: <Trash2 className={icon} />,
      },
      {
        id: "plugins",
        label: t("插件中心", "Plugins"),
        description: t("插件开关、凭据与 Python / uv 运行时", "Plugins, credentials & Python/uv runtime"),
        group: gSystem,
        icon: <Plug className={icon} />,
      },
      {
        id: "accounts",
        label: t("账号与邀请", "Accounts"),
        description: t("用户角色、权限与邀请码", "Users, roles, permissions & invites"),
        group: gSystem,
        icon: <UserCog className={icon} />,
      },
      {
        id: "security",
        label: t("站点与安全", "Site & Security"),
        description: t("站点品牌、注册策略、黑名单与限流", "Branding, registration, denylists & rate limits"),
        group: gSystem,
        icon: <Shield className={icon} />,
      },
      {
        id: "logs",
        label: t("审计日志", "Audit Logs"),
        description: t("操作审计与访问记录", "Audit trail & access logs"),
        group: gSystem,
        icon: <ScrollText className={icon} />,
      },
    ];
    return items.map((item) => ({ ...item, href: adminSectionHref(item.id) }));
  }, [t]);
}
