import { Github } from "lucide-react";
import { useI18n } from "@/components/providers/locale-provider";

const REPOSITORY_URL = "https://github.com/NayaCcR/NyaGallery";
const CREDITS = [
  { url: "https://github.com/Yuri-NagaSaki/ImageFlow", prefix: "✨", zh: "灵感来自", en: "Inspired by", label: "ImageFlow" },
  { url: "https://github.com/rr-/szurubooru", prefix: "❤️", zh: "感谢", en: "Thanks to", label: "Szurubooru" },
];

export function SiteFooter({ appName = "NyaGallery", icpBeian }: { appName?: string; icpBeian?: string | null }) {
  const { t } = useI18n();

  return (
    <footer className="flex min-h-[56px] items-center border-t border-border/75 bg-background/50 px-4 py-3 text-xs text-muted-foreground backdrop-blur-md sm:px-6 md:py-3.5">
      <div className="grid w-full items-center gap-2 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] md:gap-4">
        <div
          data-footer-left=""
          className="flex flex-wrap items-center justify-center gap-2 md:w-fit md:justify-start md:justify-self-start"
        >
          <span>
            {"🐾 "}
            {t(`${appName} 由 NayaCcR 倾心制作`, `${appName} by NayaCcR`)}
          </span>
          <a
            href={REPOSITORY_URL}
            target="_blank"
            rel="noreferrer"
            aria-label={t("NyaGallery GitHub 仓库", "NyaGallery GitHub repository")}
            className="control-glow focus-ring grid h-7 w-7 place-items-center rounded-lg border border-border/80 bg-muted/40 text-muted-foreground hover:border-primary/40 hover:bg-primary/10 hover:text-primary"
          >
            <Github className="h-3.5 w-3.5" />
          </a>
        </div>

        <div className="text-center md:justify-self-center">
          {icpBeian && (
            <a
              data-footer-center=""
              href="http://beian.miit.gov.cn"
              rel="external nofollow"
              target="_blank"
              className="inline-block underline-offset-4 transition-colors hover:text-foreground hover:underline"
            >
              {icpBeian}
            </a>
          )}
        </div>

        <div
          data-footer-right=""
          className="flex flex-wrap items-center justify-center gap-1.5 sm:gap-2 md:w-fit md:justify-end md:justify-self-end"
        >
          {CREDITS.map((credit) => (
            <a
              key={credit.url}
              href={credit.url}
              target="_blank"
              rel="noreferrer"
              className="control-glow inline-flex h-7 items-center gap-1.5 rounded-lg border border-border/80 bg-muted/35 px-2 text-[11px] transition-colors hover:border-primary/40 hover:bg-primary/10 hover:text-primary sm:h-8 sm:px-2.5 sm:text-xs"
            >
              <span aria-hidden="true">{credit.prefix}</span>
              <span>{t(credit.zh, credit.en)}</span>
              <span className="font-medium text-foreground">{credit.label}</span>
            </a>
          ))}
        </div>
      </div>
    </footer>
  );
}
