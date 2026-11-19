"use client";

import { Download, Network, RefreshCw, Save, Search, Shield } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DateTimePicker } from "@/components/ui/date-time-picker";
import { Input } from "@/components/ui/input";
import { SelectMenu } from "@/components/ui/select-menu";
import { LimitGrid, NumberField, SelectField, ToggleField } from "@/components/admin/admin-fields";
import { AccessLogRow } from "@/components/admin/admin-operation-rows";
import { bytesToMiB, formatDate, limitValue } from "@/components/admin/admin-format";
import { useI18n } from "@/components/providers/locale-provider";
import type { AccessLogItem, Role, SecurityLimitOverride, SecuritySettings, UserSummary } from "@/lib/types";

const MIB = 1024 * 1024;
const ROLES: Role[] = ["viewer", "editor", "admin", "developer"];

type AdminSecurityPanelProps = {
  busy: string | null;
  securityDraft: SecuritySettings | null;
  users: UserSummary[];
  accessLogs: AccessLogItem[];
  accessLogFilter: string;
  onAccessLogFilterChange: (value: string) => void;
  accessLogAsset: string;
  onAccessLogAssetChange: (value: string) => void;
  accessLogUser: string;
  onAccessLogUserChange: (value: string) => void;
  accessLogType: string;
  onAccessLogTypeChange: (value: string) => void;
  accessLogAfter: string;
  onAccessLogAfterChange: (value: string) => void;
  accessLogBefore: string;
  onAccessLogBeforeChange: (value: string) => void;
  roleLimitTarget: Role;
  onRoleLimitTargetChange: (value: Role) => void;
  userLimitTarget: string;
  onUserLimitTargetChange: (value: string) => void;
  onRefreshSecurity: () => unknown;
  onSaveSecurity: () => unknown;
  onRefreshAccessLogs: () => unknown;
  onPatchSecurity: (patch: Partial<SecuritySettings>) => void;
  onPatchRoleLimit: (role: string, patch: SecurityLimitOverride) => void;
  onPatchUserLimit: (username: string, patch: SecurityLimitOverride) => void;
};

export function AdminSecurityPanel({
  busy,
  securityDraft,
  users,
  accessLogs,
  accessLogFilter,
  onAccessLogFilterChange,
  accessLogAsset,
  onAccessLogAssetChange,
  accessLogUser,
  onAccessLogUserChange,
  accessLogType,
  onAccessLogTypeChange,
  accessLogAfter,
  onAccessLogAfterChange,
  accessLogBefore,
  onAccessLogBeforeChange,
  roleLimitTarget,
  onRoleLimitTargetChange,
  userLimitTarget,
  onUserLimitTargetChange,
  onRefreshSecurity,
  onSaveSecurity,
  onRefreshAccessLogs,
  onPatchSecurity,
  onPatchRoleLimit,
  onPatchUserLimit,
}: AdminSecurityPanelProps) {
  const { t } = useI18n();

  function downloadLogs(format: "json" | "csv") {
    const fields = ["id", "created_at", "username", "user_id", "asset_key", "access_type", "method", "path", "status_code", "client_ip", "user_agent"] as const;
    const rows = accessLogs.map((log) => fields.map((field) => log[field] ?? ""));
    const content = format === "json"
      ? JSON.stringify(accessLogs, null, 2)
      : [fields.join(","), ...rows.map((row) => row.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(","))].join("\\n");
    const blob = new Blob([content], { type: format === "json" ? "application/json" : "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `access-logs.${format}`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="space-y-4 rounded-lg border border-border bg-card p-6 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-medium">
            <Shield className="h-4 w-4" /> {t("admin.security.title")}
          </h2>
          {securityDraft && (
            <p className="mt-1 text-xs text-muted-foreground">
              {t("admin.security.lastUpdated", { time: formatDate(securityDraft.updated_at), username: securityDraft.updated_by_username || t("admin.security.systemDefault") })}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" disabled={busy === "security-refresh"} onClick={onRefreshSecurity}>
            <RefreshCw className="h-4 w-4" /> {t("common.refresh")}
          </Button>
          <Button size="sm" disabled={!securityDraft || busy === "security-save"} onClick={onSaveSecurity}>
            <Save className="h-4 w-4" /> {t("common.save")}
          </Button>
        </div>
      </div>

      {securityDraft && (
        <>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <ToggleField label={t("admin.security.enablePolicy")} checked={securityDraft.enabled} onChange={(value) => onPatchSecurity({ enabled: value })} />
            <ToggleField label={t("admin.security.accessLogEnabled")} checked={securityDraft.access_log_enabled} onChange={(value) => onPatchSecurity({ access_log_enabled: value })} />
            <NumberField label={t("admin.security.accessLogRetention")} value={securityDraft.access_log_retention} onChange={(value) => onPatchSecurity({ access_log_retention: value })} />
            <NumberField label={t("admin.security.maxUpload")} value={bytesToMiB(securityDraft.max_upload_bytes)} suffix="MiB" onChange={(value) => onPatchSecurity({ max_upload_bytes: value * MIB })} />
          </div>

          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <NumberField label={t("admin.security.globalConcurrency")} value={securityDraft.max_global_concurrency} onChange={(value) => onPatchSecurity({ max_global_concurrency: value })} />
            <NumberField label={t("admin.security.ipConcurrency")} value={securityDraft.max_ip_concurrency} onChange={(value) => onPatchSecurity({ max_ip_concurrency: value })} />
            <NumberField label={t("admin.security.ipRequests")} value={securityDraft.ip_requests_per_minute} onChange={(value) => onPatchSecurity({ ip_requests_per_minute: value })} />
            <NumberField label={t("admin.security.ipTraffic")} value={bytesToMiB(securityDraft.ip_bytes_per_minute)} suffix="MiB" onChange={(value) => onPatchSecurity({ ip_bytes_per_minute: value * MIB })} />
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <SelectField
              label={t("admin.security.registrationMode")}
              value={securityDraft.registration_mode}
              options={[
                { value: "closed", label: t("admin.security.registrationClosed") },
                { value: "open", label: t("admin.security.registrationOpen") },
                { value: "invite", label: t("admin.security.registrationInvite") },
              ]}
              onChange={(value) => onPatchSecurity({ registration_mode: value })}
            />
            <p className="self-end pb-1 text-xs text-muted-foreground">{t("admin.security.registrationHint")}</p>
          </div>

          <LimitGrid
            title={t("admin.security.defaultUserLimits")}
            concurrency={securityDraft.max_user_concurrency}
            requests={securityDraft.user_requests_per_minute}
            bytesMiB={bytesToMiB(securityDraft.user_bytes_per_minute)}
            onConcurrency={(value) => onPatchSecurity({ max_user_concurrency: value })}
            onRequests={(value) => onPatchSecurity({ user_requests_per_minute: value })}
            onBytesMiB={(value) => onPatchSecurity({ user_bytes_per_minute: value * MIB })}
          />

          <div className="grid gap-3 lg:grid-cols-[220px_1fr]">
            <SelectField
              label={t("admin.security.roleOverride")}
              value={roleLimitTarget}
              options={ROLES.map((role) => ({ value: role, label: role }))}
              onChange={(value) => onRoleLimitTargetChange(value)}
            />
            <LimitGrid
              title={t("admin.security.roleOverrideHint")}
              concurrency={limitValue(securityDraft.role_limits, roleLimitTarget, "max_user_concurrency")}
              requests={limitValue(securityDraft.role_limits, roleLimitTarget, "user_requests_per_minute")}
              bytesMiB={bytesToMiB(limitValue(securityDraft.role_limits, roleLimitTarget, "user_bytes_per_minute"))}
              onConcurrency={(value) => onPatchRoleLimit(roleLimitTarget, { max_user_concurrency: value })}
              onRequests={(value) => onPatchRoleLimit(roleLimitTarget, { user_requests_per_minute: value })}
              onBytesMiB={(value) => onPatchRoleLimit(roleLimitTarget, { user_bytes_per_minute: value * MIB })}
            />
          </div>

          <div className="grid gap-3 lg:grid-cols-[220px_1fr]">
            <SelectField
              label={t("admin.security.userOverride")}
              value={userLimitTarget}
              options={users.map((user) => ({ value: user.username, label: `${user.username} (${user.role})` }))}
              onChange={(value) => onUserLimitTargetChange(value)}
            />
            <LimitGrid
              title={t("admin.security.userOverrideHint")}
              concurrency={limitValue(securityDraft.user_limits, userLimitTarget, "max_user_concurrency")}
              requests={limitValue(securityDraft.user_limits, userLimitTarget, "user_requests_per_minute")}
              bytesMiB={bytesToMiB(limitValue(securityDraft.user_limits, userLimitTarget, "user_bytes_per_minute"))}
              onConcurrency={(value) => onPatchUserLimit(userLimitTarget, { max_user_concurrency: value })}
              onRequests={(value) => onPatchUserLimit(userLimitTarget, { user_requests_per_minute: value })}
              onBytesMiB={(value) => onPatchUserLimit(userLimitTarget, { user_bytes_per_minute: value * MIB })}
            />
          </div>
        </>
      )}

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-xs font-medium uppercase text-muted-foreground">
            <Network className="h-3.5 w-3.5" /> {t("admin.security.accessLogs")}
          </h3>
          <div className="flex min-w-0 flex-1 flex-wrap justify-end gap-2 sm:max-w-xl">
            <Button variant="outline" size="sm" onClick={() => downloadLogs("json")} disabled={accessLogs.length === 0}><Download className="h-4 w-4" /> JSON</Button>
            <Button variant="outline" size="sm" onClick={() => downloadLogs("csv")} disabled={accessLogs.length === 0}><Download className="h-4 w-4" /> CSV</Button>
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                value={accessLogFilter}
                onChange={(e) => onAccessLogFilterChange(e.target.value)}
                placeholder={t("admin.security.accessLogPlaceholder")}
                className="pl-8"
              />
            </div>
            <Button variant="outline" size="sm" onClick={onRefreshAccessLogs}>
              <RefreshCw className="h-4 w-4" /> {t("admin.security.query")}
            </Button>
          </div>
        </div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
          <Input value={accessLogAsset} onChange={(e) => onAccessLogAssetChange(e.target.value)} placeholder={t("admin.security.accessLogAssetPlaceholder")} />
          <Input value={accessLogUser} onChange={(e) => onAccessLogUserChange(e.target.value)} placeholder={t("admin.security.accessLogUserPlaceholder")} />
          <SelectMenu
            ariaLabel={t("admin.security.accessLogTypeAll")}
            value={accessLogType}
            onValueChange={onAccessLogTypeChange}
            align="start"
            fullWidth
            options={[
              { value: "", label: t("admin.security.accessLogTypeAll") },
              { value: "metadata", label: "metadata" },
              { value: "preview", label: "preview" },
              { value: "thumb", label: "thumb" },
              { value: "original", label: "original" },
              { value: "short_link", label: "short_link" },
              { value: "share_link", label: "share_link" },
            ]}
          />
          <DateTimePicker
            mode="datetime"
            value={accessLogAfter}
            onValueChange={onAccessLogAfterChange}
            ariaLabel={t("admin.security.accessLogAfter")}
            placeholder={t("admin.security.accessLogAfter")}
            align="end"
          />
          <DateTimePicker
            mode="datetime"
            value={accessLogBefore}
            onValueChange={onAccessLogBeforeChange}
            ariaLabel={t("admin.security.accessLogBefore")}
            placeholder={t("admin.security.accessLogBefore")}
            align="end"
          />
        </div>
        <div className="max-h-96 overflow-auto rounded-lg border border-border">
          {accessLogs.map((log) => <AccessLogRow key={log.id} log={log} />)}
          {accessLogs.length === 0 && <div className="p-8 text-center text-sm text-muted-foreground">{t("admin.security.emptyAccessLogs")}</div>}
        </div>
      </div>
    </section>
  );
}
