import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Check,
  Code2,
  Copy,
  Download,
  Eye,
  FileText,
  Loader2,
  PencilLine,
  Save,
  WrapText,
  X,
} from "lucide-react";
import { Badge, Button, Input, SegmentedControl, SelectMenu, useToast } from "@nayaccr/ui";
import { useI18n } from "@/components/providers/locale-provider";
import { MarkdownView } from "@/components/ui/markdown-view";
import { api } from "@/lib/api";
import type { AssetView } from "@/lib/types";
import { cn, formatBytes, getTextFormat, getTextFormatBadge } from "@/lib/utils";

type TextEditFormat = "markdown" | "plain" | "json" | "yaml" | "toml";

function normalizeEditFormat(raw: string): TextEditFormat {
  if (raw === "markdown" || raw === "plain" || raw === "json" || raw === "yaml" || raw === "toml") {
    return raw;
  }
  return "plain";
}

export function TextAssetReader({ asset, canEdit }: { asset: AssetView; canEdit: boolean }) {
  const { t } = useI18n();
  const { toast } = useToast();
  const qc = useQueryClient();

  const textQuery = useQuery({
    queryKey: ["assets", "text", asset.asset_key, asset.file_sha256],
    queryFn: () => api.getAssetText(asset.asset_key),
  });

  const detectedFormat = textQuery.data?.format || getTextFormat(asset);
  const isMarkdown = detectedFormat === "markdown";

  const [viewMode, setViewMode] = useState<"rendered" | "raw">(isMarkdown ? "rendered" : "raw");
  const [softWrap, setSoftWrap] = useState(true);
  const [copied, setCopied] = useState(false);

  // Inline editor state
  const [editing, setEditing] = useState(false);
  const [editorTab, setEditorTab] = useState<"write" | "split" | "preview">("write");
  const [draftTitle, setDraftTitle] = useState(asset.title || "");
  const [draftContent, setDraftContent] = useState("");
  const [draftFormat, setDraftFormat] = useState<TextEditFormat>(normalizeEditFormat(detectedFormat));

  useEffect(() => {
    setViewMode(detectedFormat === "markdown" ? "rendered" : "raw");
  }, [asset.asset_key, detectedFormat]);

  useEffect(() => {
    setEditing(false);
    setDraftTitle(asset.title || "");
  }, [asset.asset_key, asset.title]);

  const startEditing = () => {
    if (!textQuery.data) return;
    setDraftTitle(asset.title || asset.original_filename || "");
    setDraftContent(textQuery.data.content);
    setDraftFormat(normalizeEditFormat(textQuery.data.format || detectedFormat));
    setEditorTab(textQuery.data.format === "markdown" ? "split" : "write");
    setEditing(true);
  };

  const saveMutation = useMutation({
    mutationFn: () =>
      api.updateAssetText(asset.asset_key, {
        title: draftTitle.trim() || undefined,
        content: draftContent,
        format: draftFormat,
      }),
    onSuccess: (updated) => {
      qc.setQueryData(["assets", "detail", asset.asset_key], updated);
      void qc.invalidateQueries({ queryKey: ["assets", "text", asset.asset_key] });
      void qc.invalidateQueries({ queryKey: ["assets", "list"] });
      setEditing(false);
      toast({ variant: "success", title: t("文本内容已保存", "Text content saved") });
    },
    onError: (err) => toast({ variant: "error", title: t("保存失败", "Save failed"), description: String(err) }),
  });

  const handleCopy = async () => {
    const text = editing ? draftContent : textQuery.data?.content || "";
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast({ variant: "success", title: t("已复制全文到剪贴板", "Copied text to clipboard") });
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast({ variant: "error", title: t("复制失败，请手动全选复制", "Copy failed") });
    }
  };

  const content = textQuery.data?.content ?? "";
  const charCount = editing ? Array.from(draftContent).length : textQuery.data?.char_count ?? 0;
  const lineCount = editing
    ? draftContent.length === 0
      ? 0
      : draftContent.replace(/\r\n/g, "\n").split("\n").length
    : textQuery.data?.line_count ?? 0;

  return (
    <section className="ng-surface overflow-hidden">
      {/* Top document toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-card/95 px-4 py-2.5 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <FileText className="h-4 w-4 shrink-0 text-primary" />
          <Badge variant="primary" className="font-mono text-[10px]">
            {getTextFormatBadge(asset)}
          </Badge>
          <span className="truncate font-medium text-foreground" title={asset.original_filename || asset.asset_key}>
            {asset.original_filename || asset.asset_key}
          </span>
          {!textQuery.isLoading && (
            <span className="hidden shrink-0 font-mono text-[11px] text-muted-foreground sm:inline">
              · {t(`${charCount} 字 · ${lineCount} 行`, `${charCount} chars · ${lineCount} lines`)}
              {asset.file_size ? ` · ${formatBytes(asset.file_size)}` : ""}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {!editing ? (
            <>
              {isMarkdown && (
                <SegmentedControl
                  ariaLabel={t("阅读视图", "Reading mode")}
                  size="sm"
                  value={viewMode}
                  onValueChange={(v) => setViewMode(v as "rendered" | "raw")}
                  options={[
                    { value: "rendered", label: t("阅读", "Read") },
                    { value: "raw", label: t("源码", "Raw") },
                  ]}
                />
              )}
              {(!isMarkdown || viewMode === "raw") && (
                <button
                  type="button"
                  onClick={() => setSoftWrap((v) => !v)}
                  data-active={softWrap}
                  title={softWrap ? t("关闭自动换行", "Disable wrap") : t("开启自动换行", "Enable wrap")}
                  className="ng-icon-btn focus-ring h-7 w-7"
                >
                  <WrapText className="h-3.5 w-3.5" />
                </button>
              )}
              <Button size="sm" variant="outline" className="h-7 px-2.5 text-xs" onClick={() => void handleCopy()} disabled={!content}>
                {copied ? <Check className="mr-1 h-3.5 w-3.5 text-emerald-500" /> : <Copy className="mr-1 h-3.5 w-3.5" />}
                {copied ? t("已复制", "Copied") : t("复制全文", "Copy")}
              </Button>
              {canEdit && !textQuery.data?.truncated && (
                <Button size="sm" variant="outline" className="h-7 px-2.5 text-xs" onClick={startEditing} disabled={textQuery.isLoading}>
                  <PencilLine className="mr-1 h-3.5 w-3.5" />
                  {t("编辑正文", "Edit")}
                </Button>
              )}
            </>
          ) : (
            <>
              <Button size="sm" variant="ghost" className="h-7 px-2.5 text-xs" onClick={() => setEditing(false)} disabled={saveMutation.isPending}>
                <X className="mr-1 h-3.5 w-3.5" />
                {t("取消", "Cancel")}
              </Button>
              <Button size="sm" className="h-7 px-2.5 text-xs" onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
                {saveMutation.isPending ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Save className="mr-1 h-3.5 w-3.5" />}
                {t("保存正文", "Save")}
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Truncated file warning */}
      {textQuery.data?.truncated && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-700 dark:text-amber-300">
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            {t("文件超过 2 MB，页面仅展示前 2 MB 内容（不支持在线编辑）", "File exceeds 2 MB; showing first 2 MB (inline edit disabled)")}
          </span>
          <a href={asset.original_api_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium underline">
            <Download className="h-3.5 w-3.5" />
            {t("下载完整文件", "Download full file")}
          </a>
        </div>
      )}

      {/* Body: Loading / Error / Editor / Reader */}
      {textQuery.isLoading ? (
        <div className="space-y-3 p-6">
          <div className="skeleton h-6 w-1/3 rounded-md" />
          <div className="skeleton h-4 w-full rounded-md" />
          <div className="skeleton h-4 w-5/6 rounded-md" />
          <div className="skeleton h-4 w-4/6 rounded-md" />
        </div>
      ) : textQuery.error ? (
        <div className="flex flex-col items-center gap-2 p-12 text-center text-xs text-destructive">
          <AlertTriangle className="h-6 w-6" />
          <p>{t("文本内容加载失败", "Failed to load text content")}</p>
          <p className="font-mono text-[11px] opacity-80">{String(textQuery.error)}</p>
        </div>
      ) : editing ? (
        <div className="space-y-3 p-4">
          <div className="grid gap-2.5 sm:grid-cols-[minmax(0,1fr)_11rem_auto]">
            <Input
              value={draftTitle}
              onChange={(e) => setDraftTitle(e.target.value)}
              placeholder={t("文档标题", "Document title")}
              className="h-8 text-xs"
            />
            <SelectMenu
              ariaLabel={t("文本格式", "Text format")}
              size="sm"
              fullWidth
              value={draftFormat}
              onValueChange={(v) => setDraftFormat(v as TextEditFormat)}
              options={[
                { value: "markdown", label: "Markdown (.md)" },
                { value: "plain", label: t("纯文本 (.txt)", "Plain text (.txt)") },
                { value: "json", label: "JSON (.json)" },
                { value: "yaml", label: "YAML (.yaml)" },
                { value: "toml", label: "TOML (.toml)" },
              ]}
            />
            {draftFormat === "markdown" && (
              <SegmentedControl
                ariaLabel={t("编辑视图", "Editor view")}
                size="sm"
                value={editorTab}
                onValueChange={(v) => setEditorTab(v as "write" | "split" | "preview")}
                options={[
                  { value: "write", label: t("编辑", "Write") },
                  { value: "split", label: t("分屏", "Split") },
                  { value: "preview", label: t("预览", "Preview") },
                ]}
              />
            )}
          </div>

          <div
            className={cn(
              "grid gap-3",
              draftFormat === "markdown" && editorTab === "split" && "lg:grid-cols-2"
            )}
          >
            {(draftFormat !== "markdown" || editorTab !== "preview") && (
              <textarea
                value={draftContent}
                onChange={(e) => setDraftContent(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                    e.preventDefault();
                    if (!saveMutation.isPending) saveMutation.mutate();
                  }
                }}
                rows={20}
                spellCheck={false}
                placeholder={t("在此输入正文内容…（Ctrl+S 快捷保存）", "Write text here... (Ctrl+S to save)")}
                className="ng-textarea min-h-[26rem] w-full resize-y font-mono text-[13px] leading-6"
              />
            )}
            {draftFormat === "markdown" && (editorTab === "split" || editorTab === "preview") && (
              <div className="min-h-[26rem] max-h-[65vh] overflow-y-auto rounded-xl border border-border/75 bg-background/60 p-4">
                {draftContent.trim() ? (
                  <MarkdownView content={draftContent} />
                ) : (
                  <p className="text-xs text-muted-foreground">{t("暂无可预览内容", "Nothing to preview yet")}</p>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>{t("支持 Ctrl+S 快捷保存，保存后自动重新计算字数与摘要", "Ctrl+S to save; excerpt & word count update automatically")}</span>
            <span className="font-mono tabular-nums">
              {charCount} {t("字", "chars")} · {lineCount} {t("行", "lines")}
            </span>
          </div>
        </div>
      ) : (
        <div className="min-h-[22rem] bg-background/40 px-5 py-6 sm:px-7">
          {isMarkdown && viewMode === "rendered" ? (
            <MarkdownView content={content} />
          ) : (
            <pre
              className={cn(
                "font-mono text-[13.5px] leading-7 text-foreground/95",
                softWrap ? "whitespace-pre-wrap break-words" : "overflow-x-auto whitespace-pre"
              )}
            >
              {content || <span className="text-muted-foreground">{t("（空文档）", "(Empty document)")}</span>}
            </pre>
          )}
        </div>
      )}

      {/* Subtle footer hint for quick view switching */}
      {!editing && !textQuery.isLoading && !textQuery.error && (
        <div className="flex items-center justify-between border-t border-border/60 bg-muted/20 px-4 py-1.5 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            {isMarkdown && viewMode === "rendered" ? (
              <>
                <Eye className="h-3 w-3" />
                {t("Markdown 渲染阅读模式", "Markdown rendered view")}
              </>
            ) : (
              <>
                <Code2 className="h-3 w-3" />
                {t("纯文本源码视图", "Plain source view")}
              </>
            )}
          </span>
          <span className="font-mono">{textQuery.data?.mime_type || asset.mime_type || "text/plain"}</span>
        </div>
      )}
    </section>
  );
}
