"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, ChevronDown, Shuffle, Sparkles, X } from "lucide-react";
import { ContentFilterToggles } from "@/components/content/content-filter-toggles";
import { useI18n } from "@/components/providers/locale-provider";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { TagChipInput } from "@/components/ui/tag-chip-input";
import { useRandomPreview } from "@/hooks/search/use-random-preview";
import { useSearchTags } from "@/hooks/search/use-search-tags";
import { categoryColor, cn, tagCategory, tagLabel } from "@/lib/utils";
import { NyaApi } from "@/lib/api";

export default function SearchPage() {
  const { locale, t } = useI18n();
  const [naturalQuery, setNaturalQuery] = useState("");
  const [parsingNatural, setParsingNatural] = useState(false);
  const [naturalPlan, setNaturalPlan] = useState<{
    query: string;
    after: string | null;
    before: string | null;
  } | null>(null);
  const [activeSelector, setActiveSelector] = useState<string | null>(null);
  const selectorBarRef = useRef<HTMLDivElement>(null);

  const {
    selected,
    setSelected,
    selectedSet,
    selectorGroups,
    catalogGroups,
    technicalGroups,
    technicalCount,
    showTechnical,
    setShowTechnical,
    excludeAnimated,
    setExcludeAnimated,
    toggle,
    effectiveQueryParts,
    submit,
    isFetching,
    error,
  } = useSearchTags();
  const {
    showRandom,
    setShowRandom,
    randomBlobUrl,
    randomAssetKey,
    randomLoaded,
    randomError,
    handleRandom,
  } = useRandomPreview(effectiveQueryParts.join(" "));

  useEffect(() => {
    if (!activeSelector) return;
    const onPointerDown = (event: PointerEvent) => {
      if (selectorBarRef.current && !selectorBarRef.current.contains(event.target as Node)) {
        setActiveSelector(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setActiveSelector(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [activeSelector]);

  const tagDetails = useMemo(() => {
    const entries = [...selectorGroups, ...catalogGroups, ...technicalGroups]
      .flatMap(([, tags]) => tags)
      .map((tag) => [tag.name, tag] as const);
    return new Map(entries);
  }, [catalogGroups, selectorGroups, technicalGroups]);

  const labelForTag = useCallback(
    (name: string) => tagLabel(name, tagDetails.get(name)?.labels, locale),
    [locale, tagDetails]
  );

  const runNaturalParse = async (autoSubmit: boolean) => {
    if (!naturalQuery.trim() || parsingNatural) return;
    setParsingNatural(true);
    try {
      const plan = await NyaApi.parseSearchQuery(naturalQuery);
      setNaturalPlan(plan);
      if (autoSubmit && plan.query) {
        const tokens = plan.query.split(/\s+/).filter(Boolean);
        setSelected(tokens);
        submit(tokens);
      }
    } finally {
      setParsingNatural(false);
    }
  };

  const applyNatural = () => {
    if (!naturalPlan) return;
    const tokens = naturalPlan.query ? naturalPlan.query.split(/\s+/).filter(Boolean) : [];
    setSelected(tokens);
    submit(tokens);
  };

  return (
    <div className="container max-w-5xl py-8">
      <div className="mb-6 space-y-1.5">
        <h1 className="text-2xl font-semibold tracking-tight">{t("pages.search.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("pages.search.description")}</p>
      </div>

      <div className="glass-surface mb-4 space-y-2.5 rounded-2xl p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Sparkles className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-primary/80" />
            <input
              value={naturalQuery}
              onChange={(event) => setNaturalQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void runNaturalParse(event.ctrlKey || event.metaKey);
                }
              }}
              placeholder={t("pages.search.naturalPlaceholder")}
              className="h-9 w-full rounded-lg border border-input bg-background/80 pl-9 pr-8 text-sm transition-colors focus-ring"
            />
            {naturalQuery && (
              <button
                type="button"
                aria-label={t("common.close")}
                onClick={() => {
                  setNaturalQuery("");
                  setNaturalPlan(null);
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <Button
            variant="outline"
            size="sm"
            className="h-9"
            onClick={() => void runNaturalParse(false)}
            disabled={!naturalQuery.trim() || parsingNatural}
          >
            {parsingNatural ? <Spinner className="h-3.5 w-3.5" /> : null}
            {t("pages.search.parseNatural")}
          </Button>
          <Button
            size="sm"
            className="h-9"
            onClick={() => void runNaturalParse(true)}
            disabled={!naturalQuery.trim() || parsingNatural}
          >
            <ArrowRight className="h-3.5 w-3.5" />
            {t("pages.search.parseAndSearch")}
          </Button>
        </div>
        {naturalPlan && (
          <div className="animate-slide-down flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-xs text-muted-foreground">
            <span className="truncate font-mono text-foreground">
              {naturalPlan.query || t("pages.search.noTagsParsed")}
              {naturalPlan.after && ` · ${naturalPlan.after} → ${naturalPlan.before}`}
            </span>
            <Button size="sm" onClick={applyNatural}>
              {t("pages.search.applyNatural")}
            </Button>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
        <div className="min-w-0 flex-1">
          <TagChipInput
            tags={selected}
            onChange={setSelected}
            getLabel={labelForTag}
            placeholder={t("pages.search.inputPlaceholder")}
          />
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-col sm:items-end">
          <div className="flex items-center gap-1.5">
            <Button onClick={() => submit()} className="h-9 gap-1">
              <ArrowRight className="h-4 w-4" />
              {t("pages.search.title")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleRandom}
              className="h-9 gap-1 text-muted-foreground hover:text-foreground"
            >
              <Shuffle className="h-3.5 w-3.5" />
              {t("pages.search.random")}
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ContentFilterToggles />
            <label className="flex cursor-pointer select-none items-center gap-1.5 text-[11px] text-muted-foreground transition-colors hover:text-foreground">
              <input
                type="checkbox"
                checked={excludeAnimated}
                onChange={(e) => setExcludeAnimated(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-border accent-[hsl(var(--primary))]"
              />
              {t("pages.search.excludeAnimated")}
            </label>
          </div>
        </div>
      </div>

      {showRandom && (
        <div className="animate-scale-in relative mx-auto mt-6 max-w-3xl overflow-hidden rounded-2xl border border-border bg-card shadow-lg">
          <button
            type="button"
            onClick={() => setShowRandom(false)}
            className="control-glow absolute right-2.5 top-2.5 z-10 rounded-full bg-background/85 p-1.5 text-muted-foreground backdrop-blur hover:text-foreground"
            aria-label={t("common.close")}
          >
            <X className="h-4 w-4" />
          </button>
          {randomError ? (
            <div className="grid place-items-center p-16 text-center text-sm text-muted-foreground">
              {t("pages.search.emptyRandom")}
            </div>
          ) : (
            <>
              {!randomLoaded && <div className="skeleton aspect-[4/3] w-full" />}
              {randomBlobUrl &&
                (randomAssetKey ? (
                  <Link href={`/asset/${encodeURIComponent(randomAssetKey)}`}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={randomBlobUrl}
                      alt="random"
                      className={randomLoaded ? "block w-full cursor-pointer animate-fade-in" : "hidden"}
                    />
                  </Link>
                ) : (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    src={randomBlobUrl}
                    alt="random"
                    className={randomLoaded ? "block w-full animate-fade-in" : "hidden"}
                  />
                ))}
            </>
          )}
          <div className="flex items-center justify-center gap-2 border-t border-border p-2.5">
            <Button variant="ghost" size="sm" onClick={handleRandom} className="gap-1">
              <Shuffle className="h-3.5 w-3.5" /> {t("pages.search.again")}
            </Button>
            {randomAssetKey && (
              <Button variant="ghost" size="sm" asChild className="gap-1">
                <Link href={`/asset/${encodeURIComponent(randomAssetKey)}`}>
                  {t("pages.search.showDetails")}
                </Link>
              </Button>
            )}
          </div>
        </div>
      )}

      {selectorGroups.length > 0 && (
        <div ref={selectorBarRef} className="mt-4 flex flex-wrap gap-2">
          {selectorGroups.map(([category, tags]) => {
            const open = activeSelector === category;
            const picked = tags.filter((item) => selectedSet.has(item.name));
            return (
              <div key={category} className="relative">
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setActiveSelector((current) => (current === category ? null : category))}
                  className={cn(
                    "control-glow inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-all focus-ring",
                    picked.length > 0
                      ? "border-primary/40 bg-primary/10 text-primary"
                      : "border-border bg-muted/70 text-muted-foreground hover:bg-accent hover:text-foreground"
                  )}
                >
                  <span className="opacity-70">{category}:</span>
                  {picked.length > 0
                    ? picked.map((item) => tagLabel(item.name, item.labels, locale)).join(", ")
                    : t("common.all")}
                  <ChevronDown className={cn("h-3 w-3 transition-transform duration-200", open && "rotate-180")} />
                </button>
                {open && (
                  <div className="nya-glass-float animate-pop-in absolute left-0 top-full z-50 mt-1.5 max-h-64 w-56 origin-top-left overflow-auto rounded-xl p-1.5">
                    {tags.map((tag) => {
                      const checked = selectedSet.has(tag.name);
                      return (
                        <label
                          key={tag.name}
                          className={cn(
                            "flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs transition-colors hover:bg-accent",
                            checked && "bg-primary/10 font-medium text-primary"
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggle(tag.name)}
                            className="h-3.5 w-3.5 rounded border-border accent-[hsl(var(--primary))]"
                          />
                          <span className="flex-1 truncate">
                            {tagLabel(tag.name, tag.labels, locale)}
                          </span>
                          {tag.count > 0 && (
                            <span className="shrink-0 text-[10px] text-muted-foreground">{tag.count}</span>
                          )}
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="mt-6 space-y-6">
        {isFetching && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner /> {t("common.loading")}
          </div>
        )}
        {error && <div className="text-sm text-destructive">{error.message}</div>}
        {!isFetching && catalogGroups.length === 0 && (
          <div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
            {t("pages.search.tagsEmpty")}
          </div>
        )}
        {catalogGroups.map(([category, tags]) => (
          <section key={category}>
            <h2 className="mb-2 text-sm font-medium uppercase tracking-wide text-muted-foreground">
              {category}
            </h2>
            <div className="flex flex-wrap gap-1.5">
              {tags.map((tag) => {
                const checked = selectedSet.has(tag.name);
                return (
                  <label
                    key={tag.name}
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-all duration-150 hover:-translate-y-px hover:opacity-90 active:scale-95",
                      categoryColor(tag.category),
                      checked && "scale-[1.02] ring-2 ring-primary ring-offset-1 ring-offset-background"
                    )}
                    title={tag.aliases.length > 0 ? tag.aliases.join(" / ") : undefined}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggle(tag.name)}
                      className="h-3 w-3 rounded border-border accent-[hsl(var(--primary))]"
                    />
                    <span className="opacity-70">{tagCategory(tag.name)}:</span>{" "}
                    <span className="font-medium">{tagLabel(tag.name, tag.labels, locale)}</span>
                    {tag.count > 0 && <span className="opacity-50">{tag.count}</span>}
                  </label>
                );
              })}
            </div>
          </section>
        ))}

        {technicalCount > 0 && (
          <section>
            <button
              type="button"
              aria-expanded={showTechnical}
              onClick={() => setShowTechnical((value) => !value)}
              className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-ring"
            >
              <ChevronDown
                className={cn("h-4 w-4 transition-transform duration-200", showTechnical && "rotate-180")}
              />
              {t("pages.search.technicalTags")}
              <span className="text-xs opacity-60">({technicalCount})</span>
            </button>
            <div data-open={showTechnical ? "true" : "false"} className="nya-collapse">
              <div className="nya-collapse-inner">
                <div className="mt-3 space-y-4">
                  {technicalGroups.map(([category, tags]) => (
                    <div key={category}>
                      <h3 className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground/60">
                        {category}
                      </h3>
                      <div className="flex flex-wrap gap-1.5">
                        {tags.map((tag) => {
                          const checked = selectedSet.has(tag.name);
                          return (
                            <label
                              key={tag.name}
                              className={cn(
                                "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] opacity-75 transition-all duration-150 hover:opacity-100 active:scale-95",
                                checked &&
                                  "scale-[1.02] opacity-100 ring-2 ring-primary ring-offset-1 ring-offset-background"
                              )}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggle(tag.name)}
                                className="h-3 w-3 rounded border-border accent-[hsl(var(--primary))]"
                              />
                              {tagLabel(tag.name, tag.labels, locale)}
                              {tag.count > 0 && <span className="opacity-50">{tag.count}</span>}
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
