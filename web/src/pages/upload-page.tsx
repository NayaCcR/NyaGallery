import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CheckCircle2, Eye, FileImage, FileText, Globe, Loader2, PenLine, Plug, RotateCcw, Save, Sparkles, Upload, XCircle } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  Input,
  SegmentedControl,
  SelectMenu,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  useToast,
} from "@nayaccr/ui";
import { useIsEmbeddedPane } from "@/components/layout/embedded-pane-context";
import { PageHeading } from "@/components/layout/page";
import { useNyaShell } from "@/components/layout/shell/app-shell";
import { useI18n } from "@/components/providers/locale-provider";
import { MarkdownView } from "@/components/ui/markdown-view";
import { TagChipInput } from "@/components/ui/tag-chip-input";
import { api } from "@/lib/api";
import type { PluginPreviewResponse } from "@/lib/types";
import { cn, formatBytes, isTextAsset } from "@/lib/utils";

const CHUNKED_THRESHOLD_BYTES = 16 * 1024 * 1024;

interface FileSystemEntryLike {
  isFile: boolean;
  isDirectory: boolean;
  file?: (cb: (f: File) => void, errCb?: () => void) => void;
  createReader?: () => { readEntries: (cb: (entries: FileSystemEntryLike[]) => void, errCb?: () => void) => void };
}

async function collectDroppedFiles(dt: DataTransfer): Promise<File[]> {
  const items = Array.from(dt.items || []);
  const entries: FileSystemEntryLike[] = [];
  for (const it of items) {
    const raw = (it as DataTransferItem & { webkitGetAsEntry?: () => unknown }).webkitGetAsEntry?.();
    if (raw) entries.push(raw as FileSystemEntryLike);
  }

  if (entries.length === 0) {
    return Array.from(dt.files || []);
  }

  const out: File[] = [];
  const walk = async (entry: FileSystemEntryLike): Promise<void> => {
    if (entry.isFile && entry.file) {
      await new Promise<void>((resolve) => {
        entry.file!(
          (f) => {
            if (!f.name.startsWith(".")) out.push(f);
            resolve();
          },
          () => resolve()
        );
      });
    } else if (entry.isDirectory && entry.createReader) {
      const reader = entry.createReader();
      while (true) {
        const batch = await new Promise<FileSystemEntryLike[]>((resolve) => {
          reader.readEntries(
            (res) => resolve(res || []),
            () => resolve([])
          );
        });
        if (batch.length === 0) break;
        for (const child of batch) {
          await walk(child);
        }
      }
    }
  };
  for (const e of entries) {
    await walk(e);
  }
  return out;
}

async function stripExifClientSide(file: File): Promise<File> {
  const mime = file.type.toLowerCase();
  if (mime !== "image/jpeg" && mime !== "image/png" && mime !== "image/webp") {
    return file;
  }
  try {
    const bmp = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bmp.close();
      return file;
    }
    ctx.drawImage(bmp, 0, 0);
    bmp.close();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, mime, mime === "image/png" ? undefined : 0.94)
    );
    if (!blob) return file;
    return new File([blob], file.name, { type: mime, lastModified: file.lastModified });
  } catch {
    return file;
  }
}

interface QueueItem {
  id: string;
  kind: "file" | "url";
  label: string;
  sizeLabel?: string;
  file?: File;
  url?: string;
  status: "pending" | "uploading" | "done" | "skipped" | "error";
  progress?: number;
  uploadId?: string;
  assetKey?: string;
  error?: string;
}

export function UploadPage({ initialTab = "file" }: { initialTab?: "file" | "text" | "url" | "scrape" }) {
  const { t } = useI18n();
  const { toast } = useToast();
  const qc = useQueryClient();

  const [activeTab, setActiveTab] = useState<string>(initialTab);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [urlInput, setUrlInput] = useState("");
  const [textTitle, setTextTitle] = useState("");
  const [textFormat, setTextFormat] = useState<"markdown" | "plain" | "json" | "yaml" | "toml">("markdown");
  const [textContent, setTextContent] = useState("");
  const [textViewTab, setTextViewTab] = useState<"write" | "preview">("write");
  const [savingText, setSavingText] = useState(false);
  const [lastCreatedText, setLastCreatedText] = useState<{ key: string; title: string; skipped?: boolean } | null>(null);
  const [scrapeInput, setScrapeInput] = useState("");
  const [scrapePluginId, setScrapePluginId] = useState("auto");
  const [previewData, setPreviewData] = useState<PluginPreviewResponse | null>(null);
  const [scraping, setScraping] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [artistName, setArtistName] = useState("");
  const [ageRating, setAgeRating] = useState("safe");
  const [visibility, setVisibility] = useState("public");
  const [storageStrategy, setStorageStrategy] = useState("local");
  const [duplicatePolicy, setDuplicatePolicy] = useState("skip");
  const [isAI, setIsAI] = useState(false);
  const [stripExif, setStripExif] = useState(false);
  const [chunkMB, setChunkMB] = useState("4");
  const [canonicalTags, setCanonicalTags] = useState<string[]>([]);
  const [running, setRunning] = useState(false);

  const strategiesQuery = useQuery({
    queryKey: ["storage", "strategies"],
    queryFn: () => api.listStorageStrategies(),
  });
  const pluginsQuery = useQuery({
    queryKey: ["plugins", "list"],
    queryFn: () => api.listPlugins(),
  });
  const enabledScrapers = (pluginsQuery.data || []).filter(
    (p) => p.enabled && (p.manifest.url_patterns?.length || p.manifest.provides?.some((c) => c.startsWith("scraper:")))
  );

  const handlePreviewScrape = async () => {
    const target = scrapeInput.trim().split(/\r?\n/)[0]?.trim();
    if (!target) return;
    setPreviewing(true);
    setPreviewData(null);
    try {
      const res = await api.previewPluginScrape(target, scrapePluginId === "auto" ? undefined : scrapePluginId);
      setPreviewData(res);
    } catch (err) {
      toast({ variant: "error", title: t("预览失败", "Preview failed"), description: String(err) });
    } finally {
      setPreviewing(false);
    }
  };

  const handleRunScrape = async () => {
    const targets = scrapeInput
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (targets.length === 0) return;
    setScraping(true);
    let totalAssets = 0;
    let totalPosts = 0;
    for (const target of targets) {
      try {
        const res = await api.runPluginScrape({
          target,
          plugin_id: scrapePluginId === "auto" ? undefined : scrapePluginId,
          storage_strategy: storageStrategy,
          visibility,
          duplicate_policy: duplicatePolicy,
        });
        totalAssets += res.assets.length;
        totalPosts += res.posts.length;
      } catch (err) {
        toast({ variant: "error", title: `${target}`, description: String(err) });
      }
    }
    setScraping(false);
    if (totalAssets > 0 || totalPosts > 0) {
      await qc.invalidateQueries({ queryKey: ["assets"] });
      await qc.invalidateQueries({ queryKey: ["posts"] });
      toast({
        variant: "success",
        title: t("站点抓取入库完成", "Scrape completed"),
        description: t(`已归档 ${totalAssets} 张作品、${totalPosts} 条帖子`, `Archived ${totalAssets} asset(s) & ${totalPosts} post(s)`),
      });
      setScrapeInput("");
      setPreviewData(null);
    }
  };

  useEffect(() => {
    const def = strategiesQuery.data?.find((s) => s.is_default && s.enabled);
    if (def) setStorageStrategy(def.name);
  }, [strategiesQuery.data]);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  // Support Ctrl+V pasting screenshots or text files directly into queue
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.files || []).filter(
        (f) => f.type.startsWith("image/") || f.type.startsWith("video/") || isTextAsset({ mime_type: f.type, original_path: f.name })
      );
      if (files.length > 0) {
        enqueueFiles(files);
        toast({ variant: "default", title: t(`已从剪贴板加入 ${files.length} 个文件`, `Pasted ${files.length} file(s)`) });
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [t, toast]);

  const enqueueFiles = (files: FileList | File[]) => {
    const next: QueueItem[] = Array.from(files).map((file, idx) => ({
      id: `${Date.now()}-${idx}-${file.name}`,
      kind: "file",
      label: file.name,
      sizeLabel: formatBytes(file.size),
      file,
      status: "pending",
    }));
    setQueue((prev) => [...prev, ...next]);
  };

  const enqueueURLs = () => {
    const lines = urlInput
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith("http://") || l.startsWith("https://"));
    if (lines.length === 0) return;
    const next: QueueItem[] = lines.map((u, idx) => ({
      id: `${Date.now()}-url-${idx}`,
      kind: "url",
      label: u,
      url: u,
      status: "pending",
    }));
    setQueue((prev) => [...prev, ...next]);
    setUrlInput("");
  };

  const processQueueItem = async (item: QueueItem, tagList: string[]) => {
    setQueue((prev) =>
      prev.map((q) => (q.id === item.id ? { ...q, status: "uploading", progress: 0, error: undefined } : q))
    );
    try {
      let res;
      if (item.kind === "file" && item.file) {
        const uploadFile = stripExif ? await stripExifClientSide(item.file) : item.file;
        const chunkBytes = Math.max(1, Math.min(16, Number(chunkMB) || 4)) * 1024 * 1024;
        if (uploadFile.size > CHUNKED_THRESHOLD_BYTES) {
          res = await api.uploadChunkedFile(
            uploadFile,
            {
              artist_name: artistName.trim() || undefined,
              age_rating: ageRating,
              visibility,
              is_ai_generated: isAI || undefined,
              canonical_tags: tagList.length ? tagList : undefined,
              storage_strategy: storageStrategy,
              duplicate_policy: duplicatePolicy,
              chunk_size: chunkBytes,
              resume_upload_id: item.uploadId,
              onSession: (uid) => {
                setQueue((prev) => prev.map((q) => (q.id === item.id ? { ...q, uploadId: uid } : q)));
              },
            },
            (pct) => {
              setQueue((prev) => prev.map((q) => (q.id === item.id ? { ...q, progress: pct } : q)));
            }
          );
        } else {
          const form = new FormData();
          form.append("file", uploadFile);
          if (artistName.trim()) form.append("artist_name", artistName.trim());
          form.append("age_rating", ageRating);
          form.append("visibility", visibility);
          form.append("storage_strategy", storageStrategy);
          form.append("duplicate_policy", duplicatePolicy);
          if (uploadFile.lastModified > 0) form.append("last_modified_ms", String(uploadFile.lastModified));
          if (isAI) form.append("is_ai_generated", "true");
          if (tagList.length > 0) form.append("canonical_tags", tagList.join(" "));
          res = await api.uploadAsset(form);
        }
      } else if (item.kind === "url" && item.url) {
        res = await api.uploadURL({
          url: item.url,
          artist_name: artistName.trim() || undefined,
          age_rating: ageRating,
          visibility,
          is_ai_generated: isAI || undefined,
          canonical_tags: tagList.length ? tagList : undefined,
          storage_strategy: storageStrategy,
          duplicate_policy: duplicatePolicy,
        });
      } else {
        return false;
      }
      setQueue((prev) =>
        prev.map((q) =>
          q.id === item.id
            ? { ...q, status: res.duplicate_skipped ? "skipped" : "done", assetKey: res.asset_key, uploadId: undefined }
            : q
        )
      );
      return true;
    } catch (err) {
      setQueue((prev) =>
        prev.map((q) =>
          q.id === item.id ? { ...q, status: "error", error: err instanceof Error ? err.message : String(err) } : q
        )
      );
      return false;
    }
  };

  const runQueue = async () => {
    setRunning(true);
    let okCount = 0;
    const tagList = canonicalTags.map((s) => s.trim()).filter(Boolean);
    for (const item of queue) {
      if (item.status === "done" || item.status === "skipped") continue;
      if (await processQueueItem(item, tagList)) okCount++;
    }
    setRunning(false);
    if (okCount > 0) {
      await qc.invalidateQueries({ queryKey: ["assets"] });
      toast({ variant: "success", title: t(`已完成处理 ${okCount} 项`, `Processed ${okCount} item(s)`) });
    }
  };

  const handleSaveTextAsset = async () => {
    if (!textContent.trim()) return;
    setSavingText(true);
    try {
      const tagList = canonicalTags.map((s) => s.trim()).filter(Boolean);
      const res = await api.createTextAsset({
        title: textTitle.trim() || undefined,
        content: textContent,
        format: textFormat,
        artist_name: artistName.trim() || undefined,
        age_rating: ageRating,
        visibility,
        is_ai_generated: isAI || undefined,
        canonical_tags: tagList.length > 0 ? tagList : undefined,
        storage_strategy: storageStrategy,
        duplicate_policy: duplicatePolicy,
      });
      await qc.invalidateQueries({ queryKey: ["assets"] });
      setLastCreatedText({ key: res.asset_key, title: res.title || res.original_filename, skipped: res.duplicate_skipped });
      toast({
        variant: res.duplicate_skipped ? "warning" : "success",
        title: res.duplicate_skipped ? t("检测到相同文本，已去重跳过", "Duplicate text skipped") : t("文本资产已归档", "Text asset saved"),
        description: res.title || res.asset_key,
      });
      if (!res.duplicate_skipped) {
        setTextTitle("");
        setTextContent("");
        setTextViewTab("write");
      }
    } catch (err) {
      toast({ variant: "error", title: t("保存文本失败", "Failed to save text"), description: String(err) });
    } finally {
      setSavingText(false);
    }
  };

  const strategyOptions = (strategiesQuery.data || [{ name: "local", type: "local", enabled: true, is_default: true }])
    .filter((s) => s.enabled)
    .map((s) => ({ value: s.name, label: `${s.name} (${s.type})` }));

  const isEmbedded = useIsEmbeddedPane();
  const shell = useNyaShell();
  const headingInHeader = Boolean(!isEmbedded && shell?.hasHeaderToolbar);

  return (
    <div className={cn("mx-auto w-full max-w-4xl space-y-5 px-4 pb-10 sm:px-6", headingInHeader ? "pt-2 sm:pt-3" : "pt-6")}>
      <PageHeading
        icon={<Upload className="h-5 w-5" />}
        title={t("上传与导入", "Upload & Import")}
        description={t(
          "拖拽、粘贴或输入链接导入作品，自动去重并解析 EXIF / AI 参数。",
          "Drag, paste or link works to import — duplicates are skipped and EXIF / AI parameters extracted."
        )}
      />

      <Card className="ng-surface border-0">
        <CardContent className="space-y-4 p-5">
          <Tabs value={activeTab} onValueChange={setActiveTab}>
            <TabsList>
              <TabsTrigger value="file">
                <Upload className="mr-1.5 h-3.5 w-3.5" />
                {t("本地文件 / 剪贴板", "Local Files / Paste")}
              </TabsTrigger>
              <TabsTrigger value="text">
                <PenLine className="mr-1.5 h-3.5 w-3.5" />
                {t("新建文本", "Write Text")}
              </TabsTrigger>
              <TabsTrigger value="url">
                <Globe className="mr-1.5 h-3.5 w-3.5" />
                {t("远程 URL 拉取", "Remote URLs")}
              </TabsTrigger>
              <TabsTrigger value="scrape">
                <Plug className="mr-1.5 h-3.5 w-3.5" />
                {t("站点插件抓取", "Site Scrapers")}
              </TabsTrigger>
            </TabsList>

            <TabsContent value="file" className="mt-3">
              <label
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  void collectDroppedFiles(e.dataTransfer).then((files) => {
                    if (files.length) enqueueFiles(files);
                  });
                }}
                className="flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-border/80 bg-muted/25 p-8 text-center transition hover:border-primary/60 hover:bg-muted/40"
              >
                <Upload className="mb-2 h-8 w-8 text-primary" />
                <p className="text-sm font-medium">
                  {t("拖拽文件或整个文件夹到这里、点击选择，或直接 Ctrl+V 粘贴", "Drop files or folders, click to select, or Ctrl+V paste")}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">PNG · JPEG · WebP · GIF · AVIF · MP4 · WebM · Ugoira ZIP · TXT · MD · JSON</p>
                <input
                  type="file"
                  multiple
                  accept="image/*,video/mp4,video/webm,video/quicktime,.mp4,.m4v,.webm,.mov,.zip,.txt,.md,.markdown,.json,.yaml,.yml,.toml,.csv,.log,.srt,.vtt,.lrc,text/plain,text/markdown,application/json"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) enqueueFiles(e.target.files);
                    e.target.value = "";
                  }}
                />
              </label>
            </TabsContent>

            <TabsContent value="text" className="mt-3 space-y-3">
              <div className="grid gap-2.5 sm:grid-cols-[minmax(0,1fr)_11rem_auto]">
                <Input
                  value={textTitle}
                  onChange={(e) => setTextTitle(e.target.value)}
                  placeholder={t("标题（留空将自动按时间命名）", "Title (auto-named if blank)")}
                />
                <SelectMenu
                  ariaLabel={t("文本格式", "Text format")}
                  fullWidth
                  value={textFormat}
                  onValueChange={(v) => setTextFormat(v as "markdown" | "plain" | "json" | "yaml" | "toml")}
                  options={[
                    { value: "markdown", label: "Markdown (.md)" },
                    { value: "plain", label: t("纯文本 (.txt)", "Plain text (.txt)") },
                    { value: "json", label: "JSON (.json)" },
                    { value: "yaml", label: "YAML (.yaml)" },
                    { value: "toml", label: "TOML (.toml)" },
                  ]}
                />
                {textFormat === "markdown" && (
                  <SegmentedControl
                    ariaLabel={t("编辑预览切换", "Write or preview")}
                    size="sm"
                    value={textViewTab}
                    onValueChange={(v) => setTextViewTab(v as "write" | "preview")}
                    options={[
                      { value: "write", label: t("编写", "Write") },
                      { value: "preview", label: t("预览", "Preview") },
                    ]}
                  />
                )}
              </div>

              {textFormat === "markdown" && textViewTab === "preview" ? (
                <div className="min-h-[15rem] max-h-[50vh] overflow-y-auto rounded-xl border border-border/80 bg-background/60 p-4">
                  {textContent.trim() ? (
                    <MarkdownView content={textContent} />
                  ) : (
                    <p className="text-xs text-muted-foreground">{t("输入内容后可在此实时预览 Markdown 排版。", "Type content to preview Markdown rendering.")}</p>
                  )}
                </div>
              ) : (
                <Textarea
                  rows={10}
                  value={textContent}
                  onChange={(e) => setTextContent(e.target.value)}
                  placeholder={t(
                    "直接撰写笔记、Prompt、设定集或小说片段…（使用下方元数据与标签一同归档）",
                    "Write notes, prompts, lore, or snippets... (archived with the metadata & tags below)"
                  )}
                  className="min-h-[15rem] font-mono text-[13px] leading-6"
                />
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-mono text-muted-foreground tabular-nums">
                  {t(
                    `${Array.from(textContent).length} 字 · ${textContent ? textContent.replace(/\r\n/g, "\n").split("\n").length : 0} 行`,
                    `${Array.from(textContent).length} chars · ${textContent ? textContent.replace(/\r\n/g, "\n").split("\n").length : 0} lines`
                  )}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {lastCreatedText && (
                    <Link
                      to="/asset/$key"
                      params={{ key: lastCreatedText.key }}
                      className="inline-flex items-center gap-1 rounded-lg border border-primary/35 bg-primary/10 px-2.5 py-1 font-medium text-primary hover:bg-primary/15"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {t("查看刚保存的文本", "Open saved text")}: {lastCreatedText.title}
                    </Link>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    disabled={savingText || !textContent.trim()}
                    onClick={() => void handleSaveTextAsset()}
                  >
                    {savingText ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Save className="mr-1.5 h-3.5 w-3.5" />}
                    {t("保存为文本资产", "Save Text Asset")}
                  </Button>
                </div>
              </div>
            </TabsContent>

            <TabsContent value="url" className="mt-3 space-y-2">
              <Textarea
                rows={4}
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder={t("每行粘贴一个公开图片 http(s) URL（服务端带 SSRF 防护直连拉取）...", "Paste one public http(s) image URL per line...")}
              />
              <Button type="button" variant="outline" size="sm" onClick={enqueueURLs} disabled={!urlInput.trim()}>
                {t("加入上传队列", "Add URLs to Queue")}
              </Button>
            </TabsContent>

            <TabsContent value="scrape" className="mt-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>
                  {t(
                    "粘贴 Pixiv / X / FANBOX / Misskey 作品链接（每行一条），自动匹配已启用抓取插件。",
                    "Paste Pixiv / X / FANBOX / Misskey links (one per line) to match enabled scraper plugins."
                  )}
                </span>
                <div className="w-52">
                  <SelectMenu
                    ariaLabel={t("抓取插件", "Scraper plugin")}
                    fullWidth
                    size="sm"
                    value={scrapePluginId}
                    onValueChange={setScrapePluginId}
                    options={[
                      { value: "auto", label: t("自动匹配链接 (url_patterns)", "Auto-match URL") },
                      ...enabledScrapers.map((p) => ({ value: p.manifest.id, label: p.manifest.name })),
                    ]}
                  />
                </div>
              </div>
              <Textarea
                rows={4}
                value={scrapeInput}
                onChange={(e) => setScrapeInput(e.target.value)}
                placeholder="https://www.pixiv.net/artworks/123456789&#10;https://x.com/artist/status/1234567890"
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => void handlePreviewScrape()} disabled={!scrapeInput.trim() || previewing}>
                  {previewing ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Eye className="mr-1.5 h-3.5 w-3.5" />}
                  {t("只读预览首条", "Preview First")}
                </Button>
                <Button type="button" size="sm" onClick={() => void handleRunScrape()} disabled={!scrapeInput.trim() || scraping}>
                  {scraping ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="mr-1.5 h-3.5 w-3.5" />}
                  {t("抓取并归档", "Scrape & Archive")}
                </Button>
                {enabledScrapers.length === 0 && (
                  <Link to="/admin/$section" params={{ section: "plugins" }} className="text-xs text-primary underline">
                    {t("尚无已启用的抓取插件，前往管理后台 → 插件中心启用", "Enable scraper plugins in Admin → Plugins")}
                  </Link>
                )}
              </div>
              {previewData && (
                <div className="space-y-2 rounded-xl border border-border/70 bg-muted/30 p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">{t("抓取前只读预览（未落库）", "Read-only Preview")}</span>
                    <Badge variant="primary">{previewData.plugin_id}</Badge>
                  </div>
                  {(previewData.artworks || []).map((art) => (
                    <div key={art.source_id} className="space-y-1 rounded-lg bg-card/80 p-2.5">
                      <p className="font-medium">{art.title} · {art.artist_name || "-"}</p>
                      <p className="text-muted-foreground">
                        {art.source}:{art.source_id} · {art.media?.length || 0} media · {art.age_rating || "safe"}
                      </p>
                      {art.source_tags && art.source_tags.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {art.source_tags.slice(0, 12).map((tg) => (
                            <span key={tg} className="rounded bg-muted px-1.5 py-0.5 text-[10px]">
                              {tg}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </TabsContent>
          </Tabs>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div className="min-w-0 space-y-1">
              <label className="text-xs text-muted-foreground">{t("画师名（可选）", "Artist Name")}</label>
              <Input value={artistName} onChange={(e) => setArtistName(e.target.value)} placeholder="e.g. mika_pikazo" />
            </div>
            <div className="min-w-0 space-y-1">
              <label className="text-xs text-muted-foreground">{t("内容分级", "Age Rating")}</label>
              <SelectMenu
                ariaLabel={t("内容分级", "Age rating")}
                fullWidth
                value={ageRating}
                onValueChange={setAgeRating}
                options={[
                  { value: "safe", label: t("全年龄 (safe)", "Safe") },
                  { value: "r18", label: "R-18" },
                  { value: "r18g", label: "R-18G" },
                ]}
              />
            </div>
            <div className="min-w-0 space-y-1">
              <label className="text-xs text-muted-foreground">{t("可见性", "Visibility")}</label>
              <SelectMenu
                ariaLabel={t("可见性", "Visibility")}
                fullWidth
                value={visibility}
                onValueChange={setVisibility}
                options={[
                  { value: "public", label: t("公开", "Public") },
                  { value: "private", label: t("私有", "Private") },
                ]}
              />
            </div>
            <div className="min-w-0 space-y-1">
              <label className="text-xs text-muted-foreground">{t("存储策略", "Storage Strategy")}</label>
              <SelectMenu
                ariaLabel={t("存储策略", "Storage strategy")}
                fullWidth
                value={storageStrategy}
                onValueChange={setStorageStrategy}
                options={strategyOptions}
              />
            </div>
            <div className="min-w-0 space-y-1">
              <label className="text-xs text-muted-foreground">{t("SHA-256 重复策略", "Duplicate Policy")}</label>
              <SelectMenu
                ariaLabel={t("重复策略", "Duplicate policy")}
                fullWidth
                value={duplicatePolicy}
                onValueChange={setDuplicatePolicy}
                options={[
                  { value: "skip", label: t("跳过已存在作品", "Skip existing") },
                  { value: "overwrite", label: t("覆盖更新元数据/标签", "Overwrite metadata/tags") },
                  { value: "keep_both", label: t("保留两份", "Keep both") },
                ]}
              />
            </div>
            <div className="min-w-0 space-y-1 sm:col-span-2 lg:col-span-3">
              <label className="text-xs text-muted-foreground">{t("标准标签（支持自动补全）", "Canonical Tags")}</label>
              <TagChipInput
                value={canonicalTags}
                onChange={setCanonicalTags}
                placeholder={t("输入标签如 character:miku，按回车或空格添加…", "Add tags like character:miku...")}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-2">
                <Switch checked={isAI} onCheckedChange={setIsAI} />
                <span className="text-xs text-muted-foreground">
                  {t("标记 AI 生成", "Mark AI")}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Switch checked={stripExif} onCheckedChange={setStripExif} />
                <span className="text-xs text-muted-foreground">
                  {t("擦除原图 EXIF 隐私", "Strip EXIF privacy")}
                </span>
              </div>
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span>{t("分片", "Chunk")}:</span>
                <SelectMenu
                  ariaLabel={t("分片大小", "Chunk size")}
                  size="sm"
                  value={chunkMB}
                  onValueChange={setChunkMB}
                  options={[
                    { value: "2", label: "2 MB" },
                    { value: "4", label: "4 MB" },
                    { value: "8", label: "8 MB" },
                    { value: "16", label: "16 MB" },
                  ]}
                />
              </div>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setQueue([])} disabled={running || queue.length === 0}>
                {t("清空队列", "Clear")}
              </Button>
              <Button size="sm" onClick={() => void runQueue()} disabled={running || queue.length === 0}>
                {running && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                {t(`开始归档 (${queue.length})`, `Start (${queue.length})`)}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {queue.length > 0 && (
        <Card className="border-border/80 bg-card/85">
          <CardContent className="divide-y divide-border/60 p-0">
            {queue.map((item) => (
              <div key={item.id} className="flex items-center justify-between gap-3 px-4 py-3 text-xs">
                <div className="flex min-w-0 items-center gap-2.5">
                  {item.kind === "url" ? (
                    <Globe className="h-4 w-4 shrink-0 text-primary" />
                  ) : item.file && isTextAsset({ mime_type: item.file.type, original_path: item.file.name }) ? (
                    <FileText className="h-4 w-4 shrink-0 text-primary" />
                  ) : (
                    <FileImage className="h-4 w-4 shrink-0 text-muted-foreground" />
                  )}
                  <span className="truncate font-medium">{item.label}</span>
                  {item.sizeLabel && <span className="shrink-0 text-muted-foreground">{item.sizeLabel}</span>}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {item.status === "pending" && <Badge>{t("等待中", "Pending")}</Badge>}
                  {item.status === "uploading" && (
                    <Badge variant="primary">
                      <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                      {typeof item.progress === "number" && item.progress > 0
                        ? `${t("分片上传", "Uploading")} ${item.progress}%`
                        : t("处理中", "Processing")}
                    </Badge>
                  )}
                  {item.status === "skipped" && item.assetKey && (
                    <Link to="/asset/$key" params={{ key: item.assetKey }}>
                      <Badge variant="warning" className="cursor-pointer">
                        {t("已去重跳过", "Duplicate")} · {item.assetKey}
                      </Badge>
                    </Link>
                  )}
                  {item.status === "done" && item.assetKey && (
                    <Link to="/asset/$key" params={{ key: item.assetKey }}>
                      <Badge variant="success" className="cursor-pointer">
                        <CheckCircle2 className="mr-1 h-3 w-3" />
                        {item.assetKey}
                      </Badge>
                    </Link>
                  )}
                  {item.status === "error" && (
                    <div className="flex items-center gap-1.5">
                      <Badge variant="destructive" title={item.error}>
                        <XCircle className="mr-1 h-3 w-3" />
                        {item.error || t("失败", "Error")}
                      </Badge>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-6 px-2 text-[11px]"
                        disabled={running}
                        onClick={() => {
                          const tagList = canonicalTags.map((s) => s.trim()).filter(Boolean);
                          void processQueueItem(item, tagList).then((ok) => {
                            if (ok) void qc.invalidateQueries({ queryKey: ["assets"] });
                          });
                        }}
                      >
                        <RotateCcw className="mr-1 h-3 w-3" />
                        {t("续传重试", "Retry")}
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
