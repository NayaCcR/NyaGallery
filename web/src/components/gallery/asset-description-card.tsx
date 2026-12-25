import { Fragment, useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileText,
  Globe,
  Loader2,
  MessageSquareText,
  PencilLine,
  RotateCcw,
  Save,
  X,
} from "lucide-react";
import { Button, CopyButton, useToast } from "@nayaccr/ui";
import { useI18n } from "@/components/providers/locale-provider";
import { api } from "@/lib/api";
import type { AssetDescriptionInfo, AssetView } from "@/lib/types";
import { cn, formatDate } from "@/lib/utils";

const URL_RE = /(https?:\/\/[^\s<>()]+)/g;

function renderLinkifiedText(text: string) {
  const parts = text.split(URL_RE);
  return parts.map((part, idx) => {
    if (part.startsWith("http://") || part.startsWith("https://")) {
      return (
        <a
          key={idx}
          href={part}
          target="_blank"
          rel="noopener noreferrer"
          className="break-all font-medium text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary"
        >
          {part}
        </a>
      );
    }
    return <Fragment key={idx}>{part}</Fragment>;
  });
}

export function AssetDescriptionCard({ asset, canEdit }: { asset: AssetView; canEdit: boolean }) {
  const { t } = useI18n();
  const { toast } = useToast();
  const qc = useQueryClient();

  const info: AssetDescriptionInfo = asset.description_info ?? {
    text: "",
    origin: "none",
    is_manually_edited: false,
  };

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(info.text || "");
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    setEditing(false);
    setExpanded(false);
    setDraft(info.text || "");
  }, [asset.asset_key, info.text]);

  const saveMutation = useMutation({
    mutationFn: (payload: { description?: string; reset_description?: boolean }) =>
      api.patchAsset(asset.asset_key, payload),
    onSuccess: (updated, vars) => {
      qc.setQueryData(["assets", "detail", asset.asset_key], updated);
      setEditing(false);
      toast({
        variant: "success",
        title: vars.reset_description
          ? t("已恢复来源原始简介", "Restored original source description")
          : t("作品简介已保存", "Description saved"),
      });
    },
    onError: (err) =>
      toast({ variant: "error", title: t("保存失败", "Save failed"), description: String(err) }),
  });

  const hasText = info.text.trim().length > 0;
  const hasSourceText = Boolean(info.source_text && info.source_text.trim().length > 0);
  const hasAttachmentAlt = Boolean(info.attachment_alt && info.attachment_alt.trim().length > 0);
  const isPostOrigin = info.origin === "post" || Boolean(info.linked_post_key);

  // If there is no caption/post text/alt text and user cannot edit, hide the empty widget completely.
  if (!hasText && !hasAttachmentAlt && !canEdit) {
    return null;
  }

  const lineCount = hasText ? info.text.split("\n").length : 0;
  const isLong = info.text.length > 260 || lineCount > 6;

  const provenanceBadge = (() => {
    switch (info.origin) {
      case "post":
        return {
          tone: "border-primary/35 bg-primary/10 text-primary",
          icon: <MessageSquareText className="h-2.5 w-2.5" />,
          label: info.source_label
            ? t(`来自来源 · ${info.source_label} 帖子`, `From ${info.source_label} Post`)
            : t("来自来源 · 帖子", "From Post"),
        };
      case "source":
        return {
          tone: "border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300",
          icon: <Globe className="h-2.5 w-2.5" />,
          label: info.source_label
            ? t(`来自来源 · ${info.source_label}`, `From ${info.source_label}`)
            : t("来自来源", "From Source"),
        };
      case "edited":
        return {
          tone: "border-amber-500/40 bg-amber-500/12 text-amber-700 dark:text-amber-300",
          icon: <PencilLine className="h-2.5 w-2.5" />,
          label: t("已手动编辑", "Manually Edited"),
        };
      case "manual":
        return {
          tone: "border-amber-500/40 bg-amber-500/12 text-amber-700 dark:text-amber-300",
          icon: <PencilLine className="h-2.5 w-2.5" />,
          label: t("手动编辑", "Manual"),
        };
      default:
        return null;
    }
  })();

  const headingLabel = isPostOrigin && !info.is_manually_edited
    ? t("帖子文本", "Post Text")
    : t("作品简介", "Description");

  return (
    <section className="space-y-2 rounded-xl border border-border/80 bg-card/80 p-3">
      {/* Header row with title, provenance badge, and quick buttons */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <h2 className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
            {isPostOrigin ? (
              <MessageSquareText className="h-3.5 w-3.5 text-primary" />
            ) : (
              <FileText className="h-3.5 w-3.5 text-primary" />
            )}
            {headingLabel}
          </h2>
          {provenanceBadge && (
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium leading-none",
                provenanceBadge.tone
              )}
              title={
                info.is_manually_edited && info.edited_at
                  ? t(
                      `由 ${info.edited_by || "用户"} 编辑于 ${formatDate(info.edited_at)}`,
                      `Edited by ${info.edited_by || "user"} at ${formatDate(info.edited_at)}`
                    )
                  : undefined
              }
            >
              {provenanceBadge.icon}
              {provenanceBadge.label}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {!editing && hasText && (
            <CopyButton
              value={info.text}
              size="sm"
              variant="ghost"
              className="h-6 px-1.5"
              label=""
              copiedLabel=""
            />
          )}
          {!editing && info.linked_post_url && (
            <a
              href={info.linked_post_url}
              target="_blank"
              rel="noopener noreferrer"
              title={t("打开来源原帖", "Open original post")}
              className="ng-icon-btn h-6 w-6"
            >
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
          {canEdit && !editing && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() => {
                setDraft(info.text || "");
                setEditing(true);
              }}
            >
              <PencilLine className="mr-1 h-3 w-3" />
              {hasText ? t("编辑", "Edit") : t("添加", "Add")}
            </Button>
          )}
        </div>
      </div>

      {/* Content warning from linked post (e.g. Misskey CW) */}
      {info.linked_post_cw && !editing && (
        <div className="flex items-center gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-700 dark:text-amber-300">
          <AlertTriangle className="h-3 w-3 shrink-0" />
          <span className="font-medium">CW:</span>
          <span className="break-words">{info.linked_post_cw}</span>
        </div>
      )}

      {/* Editor or Reader body */}
      {editing ? (
        <div className="space-y-2">
          <textarea
            rows={5}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && (e.key === "Enter" || e.key.toLowerCase() === "s")) {
                e.preventDefault();
                if (!saveMutation.isPending) saveMutation.mutate({ description: draft });
              }
            }}
            placeholder={t(
              "填写作品简介、作者留言或翻译备注…（Ctrl+Enter 保存）",
              "Write artwork caption, notes, or translation... (Ctrl+Enter to save)"
            )}
            className="ng-textarea min-h-[7rem] w-full resize-y text-xs leading-relaxed"
            autoFocus
          />
          {hasSourceText && (
            <p className="text-[11px] text-muted-foreground">
              {t(
                `保存自定义内容后将标注「已手动编辑」，原始 ${info.source_label || "来源"} 文案会完整保留；留空保存或点恢复可回到来源原文。`,
                `Custom edits are marked as manually edited while preserving the original ${info.source_label || "source"} caption.`
              )}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                className="h-7 px-2.5 text-xs"
                disabled={saveMutation.isPending}
                onClick={() => saveMutation.mutate({ description: draft })}
              >
                {saveMutation.isPending ? (
                  <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                ) : (
                  <Save className="mr-1 h-3 w-3" />
                )}
                {t("保存", "Save")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs"
                disabled={saveMutation.isPending}
                onClick={() => {
                  setDraft(info.text || "");
                  setEditing(false);
                }}
              >
                <X className="mr-1 h-3 w-3" />
                {t("取消", "Cancel")}
              </Button>
            </div>
            {info.is_manually_edited && hasSourceText && (
              <Button
                size="sm"
                variant="outline"
                className="h-7 px-2 text-[11px]"
                disabled={saveMutation.isPending}
                onClick={() => saveMutation.mutate({ reset_description: true })}
              >
                <RotateCcw className="mr-1 h-3 w-3" />
                {t("恢复来源原文", "Restore Source")}
              </Button>
            )}
          </div>
        </div>
      ) : hasText ? (
        <div className="space-y-2">
          <div
            className={cn(
              "whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground/90",
              isLong && !expanded && "line-clamp-6"
            )}
          >
            {renderLinkifiedText(info.text)}
          </div>

          {isLong && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
            >
              {expanded ? (
                <>
                  <ChevronUp className="h-3 w-3" />
                  {t("收起简介", "Show less")}
                </>
              ) : (
                <>
                  <ChevronDown className="h-3 w-3" />
                  {t("展开全部", "Read more")}
                </>
              )}
            </button>
          )}

          {/* Edited metadata & expandable original source text comparison */}
          {info.origin === "edited" && hasSourceText && (
            <details className="rounded-lg border border-border/70 bg-muted/35 px-2.5 py-1.5 text-[11px]">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-muted-foreground hover:text-foreground">
                <span>
                  {t(
                    `查看来源原文（来自 ${info.source_label || "来源"}）`,
                    `View original (${info.source_label || "source"})`
                  )}
                </span>
                {info.edited_at && (
                  <span className="truncate font-mono text-[10px] opacity-80">
                    {formatDate(info.edited_at)}
                  </span>
                )}
              </summary>
              <div className="mt-2 space-y-2 border-t border-border/60 pt-2">
                <p className="whitespace-pre-wrap break-words leading-relaxed text-muted-foreground">
                  {renderLinkifiedText(info.source_text!)}
                </p>
                {canEdit && (
                  <button
                    type="button"
                    disabled={saveMutation.isPending}
                    onClick={() => saveMutation.mutate({ reset_description: true })}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline disabled:opacity-50"
                  >
                    <RotateCcw className="h-3 w-3" />
                    {t("恢复为来源原文", "Restore original caption")}
                  </button>
                )}
              </div>
            </details>
          )}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {t("暂无作品简介，点击右上角「添加」手动填写。", "No description yet — click Add to write one.")}
        </p>
      )}

      {/* Per-image attachment alt text / comment from linked post */}
      {hasAttachmentAlt && !editing && (
        <div className="rounded-lg border border-border/60 bg-muted/30 px-2.5 py-1.5 text-[11px]">
          <span className="font-medium text-muted-foreground">{t("图片注释 (Alt)：", "Image Alt: ")}</span>
          <span className="whitespace-pre-wrap break-words text-foreground/85">{info.attachment_alt}</span>
        </div>
      )}
    </section>
  );
}
