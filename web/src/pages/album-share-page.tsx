import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ExternalLink, Images, Lock, ShieldAlert } from "lucide-react";
import { Button, Card, CardContent, Input } from "@nayaccr/ui";
import { ImageLightbox } from "@/components/gallery/image-lightbox";
import { ApiError, api } from "@/lib/api";
import type { AssetView } from "@/lib/types";

export function AlbumSharePage({ token }: { token: string }) {
  const [passwordInput, setPasswordInput] = useState("");
  const [submittedPassword, setSubmittedPassword] = useState("");
  const [lightboxAsset, setLightboxAsset] = useState<AssetView | null>(null);

  const shareQuery = useQuery({
    queryKey: ["album-share", token, submittedPassword],
    queryFn: () => api.resolveAlbumShareLink(token, submittedPassword || undefined),
    retry: false,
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
                <h1 className="text-base font-semibold">受密码保护的共享相册</h1>
                <p className="text-xs text-muted-foreground">请输入访问密码以浏览相册内容。</p>
              </div>
            </div>
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                setSubmittedPassword(passwordInput.trim());
              }}
            >
              <Input type="password" value={passwordInput} onChange={(e) => setPasswordInput(e.target.value)} placeholder="输入访问密码…" autoFocus />
              {wrongPassword && <p className="text-xs text-destructive">密码不正确，请重试。</p>}
              <Button type="submit" className="w-full" disabled={!passwordInput.trim()}>
                解锁相册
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
              <h1 className="text-base font-semibold">相册分享链接不可用</h1>
              <p className="text-xs text-muted-foreground">该链接可能已过期、达到访问上限或已被撤销。</p>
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

  const { album, assets } = shareQuery.data;

  return (
    <div className="min-h-screen bg-background px-4 py-6 sm:px-6 lg:px-10">
      <div className="mx-auto max-w-6xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="ng-icon-tile">
              <Images className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-lg font-semibold">{album.name}</h1>
              <p className="text-xs text-muted-foreground">
                {album.description ? `${album.description} · ` : ""}共 {assets.length} 张作品
              </p>
            </div>
          </div>
          <Link to="/">
            <Button variant="outline" size="sm">
              <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
              进入画廊
            </Button>
          </Link>
        </div>

        <div className="columns-2 gap-3 sm:columns-3 lg:columns-4 xl:columns-5">
          {assets.map((asset) => (
            <button
              key={asset.asset_key}
              type="button"
              onClick={() => setLightboxAsset(asset)}
              className="ng-card mb-3 block w-full overflow-hidden text-left transition-transform hover:-translate-y-0.5"
            >
              <img
                src={asset.thumb_api_url}
                alt={asset.title || asset.original_filename}
                loading="lazy"
                className="w-full object-cover"
              />
              <div className="px-2.5 py-2">
                <p className="truncate text-xs font-medium">{asset.title || asset.original_filename}</p>
              </div>
            </button>
          ))}
        </div>
      </div>

      <ImageLightbox
        open={Boolean(lightboxAsset)}
        onClose={() => setLightboxAsset(null)}
        src={lightboxAsset?.preview_api_url || ""}
        originalSrc={lightboxAsset?.original_api_url}
        alt={lightboxAsset?.title || lightboxAsset?.original_filename || ""}
        width={lightboxAsset?.width}
        height={lightboxAsset?.height}
      />
    </div>
  );
}
