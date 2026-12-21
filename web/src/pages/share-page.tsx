import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Check, Copy, Download, ExternalLink, FileText, Lock, Maximize2, ShieldAlert } from "lucide-react";
import { Badge, Button, Card, CardContent, Input } from "@nayaccr/ui";
import { ImageLightbox } from "@/components/gallery/image-lightbox";
import { MarkdownView } from "@/components/ui/markdown-view";
import { TagChip } from "@/components/ui/tag-chip";
import { ApiError, api } from "@/lib/api";
import { formatBytes, formatDate, getTextFormat, getTextFormatBadge, isTextAsset, isVideoAsset } from "@/lib/utils";

export function SharePage({ token }: { token: string }) {
  const [passwordInput, setPasswordInput] = useState("");
  const [submittedPassword, setSubmittedPassword] = useState("");
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [previewFallback, setPreviewFallback] = useState(false);
  const [copiedText, setCopiedText] = useState(false);

  const shareQuery = useQuery({
    queryKey: ["share", token, submittedPassword],
    queryFn: () => api.resolveShareLink(token, submittedPassword || undefined),
    retry: false,
  });

  const resolvedAsset = shareQuery.data?.asset;
  const resolvedIsText = Boolean(resolvedAsset && isTextAsset(resolvedAsset));
  const sharedTextQuery = useQuery({
    queryKey: ["share", "text", token, resolvedAsset?.original_api_url],
    queryFn: async () => {
      const resp = await fetch(resolvedAsset!.original_api_url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      return resp.text();
    },
    enabled: Boolean(resolvedIsText && resolvedAsset?.original_api_url),
  });

  const apiErr = shareQuery.error instanceof ApiError ? shareQuery.error : null;
  const needsPassword = Boolean(apiErr?.payload?.password_required);
  const wrongPassword = Boolean(apiErr?.payload?.wrong_password);

  if (shareQuery.isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-6">
        <div className="h-10 w-10 animate-spin rounded-full border-2 border-primary/30 border-t-primary" />
      </div>
    );
  }

  if (needsPassword) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-6">
        <Card className="w-full max-w-sm border-border/80 bg-card/95 shadow-lg">
          <CardContent className="space-y-4 p-6">
            <div className="flex items-center gap-3">
              <div className="grid h-10 w-10 place-items-center rounded-xl bg-primary/12 text-primary">
                <Lock className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-base font-semibold">受密码保护的分享</h1>
                <p className="text-xs text-muted-foreground">请输入提取密码以查看此作品。</p>
              </div>
            </div>
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                setSubmittedPassword(passwordInput.trim());
              }}
            >
              <Input
                type="password"
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                placeholder="输入访问密码…"
                autoFocus
              />
              {wrongPassword && (
                <p className="text-xs text-destructive">密码不正确，请重新输入。</p>
              )}
              <Button type="submit" className="w-full" disabled={!passwordInput.trim()}>
                解锁查看
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (shareQuery.error || !shareQuery.data) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-6">
        <Card className="w-full max-w-md border-border/80 bg-card/95 shadow-lg">
          <CardContent className="space-y-4 p-6 text-center">
            <ShieldAlert className="mx-auto h-10 w-10 text-muted-foreground" />
            <div className="space-y-1">
              <h1 className="text-base font-semibold">分享链接不可用</h1>
              <p className="text-xs text-muted-foreground">
                该链接可能已过期、已达到访问上限或已被分享者撤销。
              </p>
            </div>
            <Link to="/">
              <Button variant="outline" size="sm">
                返回画廊首页
              </Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  const { asset, link } = shareQuery.data;
  const isText = isTextAsset(asset);
  const isVideo = !isText && isVideoAsset(asset);
  const textFormat = isText ? getTextFormat(asset) : "plain";
  const displaySrc = previewFallback ? asset.original_api_url : asset.preview_api_url;

  return (
    <div className="min-h-screen bg-background px-4 py-6 sm:px-6 lg:px-10">
      <div className="mx-auto max-w-5xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="truncate text-lg font-semibold tracking-tight">
              {asset.title || asset.original_filename}
            </h1>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {isText && (
                <Badge variant="primary" className="gap-1 font-mono text-[10px]">
                  <FileText className="h-2.5 w-2.5" />
                  {getTextFormatBadge(asset)}
                </Badge>
              )}
              {asset.artist_name && <span>作者：{asset.artist_name}</span>}
              {asset.width && asset.height && (
                <span className="ng-num">
                  {asset.width} × {asset.height}
                </span>
              )}
              {asset.file_size ? <span className="ng-num">{formatBytes(asset.file_size)}</span> : null}
              {link.expires_at && <span>过期时间：{formatDate(link.expires_at)}</span>}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {isText && sharedTextQuery.data && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  void navigator.clipboard.writeText(sharedTextQuery.data || "").then(() => {
                    setCopiedText(true);
                    window.setTimeout(() => setCopiedText(false), 1800);
                  });
                }}
              >
                {copiedText ? <Check className="mr-1.5 h-3.5 w-3.5 text-emerald-500" /> : <Copy className="mr-1.5 h-3.5 w-3.5" />}
                {copiedText ? "已复制" : "复制全文"}
              </Button>
            )}
            {!isVideo && !isText && (
              <Button variant="outline" size="sm" onClick={() => setLightboxOpen(true)}>
                <Maximize2 className="mr-1.5 h-3.5 w-3.5" />
                全屏查看
              </Button>
            )}
            <a href={asset.original_api_url} download={asset.original_filename}>
              <Button size="sm">
                <Download className="mr-1.5 h-3.5 w-3.5" />
                {isText ? "下载文本" : "下载原图"}
              </Button>
            </a>
            <Link to="/">
              <Button variant="ghost" size="sm">
                <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                进入画廊
              </Button>
            </Link>
          </div>
        </div>

        <Card className="overflow-hidden border-border/80 bg-card/90 shadow-md">
          {isText ? (
            <div className="min-h-[320px] p-5 sm:p-7">
              {sharedTextQuery.isLoading ? (
                <div className="space-y-3">
                  <div className="skeleton h-6 w-1/3 rounded" />
                  <div className="skeleton h-4 w-full rounded" />
                  <div className="skeleton h-4 w-5/6 rounded" />
                </div>
              ) : sharedTextQuery.error ? (
                <p className="text-center text-xs text-destructive">文本内容加载失败</p>
              ) : textFormat === "markdown" ? (
                <MarkdownView content={sharedTextQuery.data || ""} />
              ) : (
                <pre className="whitespace-pre-wrap break-words font-mono text-[13.5px] leading-7 text-foreground/95">
                  {sharedTextQuery.data || ""}
                </pre>
              )}
            </div>
          ) : (
            <div className="flex min-h-[360px] items-center justify-center bg-muted/25 p-3 sm:p-5">
              {isVideo ? (
                <video
                  src={asset.original_api_url}
                  poster={asset.preview_api_url}
                  controls
                  playsInline
                  className="max-h-[78vh] w-full rounded-lg bg-black/85 object-contain"
                />
              ) : (
                <img
                  src={displaySrc}
                  alt={asset.title || asset.original_filename}
                  onError={() => {
                    if (!previewFallback) setPreviewFallback(true);
                  }}
                  onClick={() => setLightboxOpen(true)}
                  className="max-h-[78vh] w-auto cursor-zoom-in rounded-lg object-contain"
                />
              )}
            </div>
          )}
        </Card>

        {(asset.derived_tags?.length > 0 || asset.age_rating) && (
          <div className="flex flex-wrap items-center gap-1.5">
            {asset.age_rating && (
              <Badge variant={asset.age_rating === "safe" ? "secondary" : "warning"}>
                {asset.age_rating.toUpperCase()}
              </Badge>
            )}
            {(asset.derived_tags || []).slice(0, 30).map((tag) => (
              <TagChip key={tag} tag={tag} size="sm" />
            ))}
          </div>
        )}
      </div>

      {!isVideo && (
        <ImageLightbox
          open={lightboxOpen}
          onClose={() => setLightboxOpen(false)}
          src={displaySrc}
          originalSrc={asset.original_api_url}
          alt={asset.title || asset.original_filename}
          width={asset.width}
          height={asset.height}
        />
      )}
    </div>
  );
}
