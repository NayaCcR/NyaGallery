import type { ReactNode } from "react";
import { X } from "lucide-react";
import { cn, tagBody, tagCategory } from "@/lib/utils";
import { tagToneStyle } from "@/lib/tag-style";

export interface TagChipProps {
  tag: string;
  /** Override the displayed text (e.g. a localized label). */
  label?: ReactNode;
  active?: boolean;
  size?: "xs" | "sm" | "md";
  showCategory?: boolean;
  count?: number;
  onClick?: (tag: string) => void;
  onRemove?: (tag: string) => void;
  className?: string;
  title?: string;
}

const SIZE_CLASS: Record<NonNullable<TagChipProps["size"]>, string> = {
  xs: "h-5 gap-1 px-1.5 text-[10.5px]",
  sm: "h-6 gap-1 px-2 text-[11.5px]",
  md: "h-7 gap-1.5 px-2.5 text-xs",
};

/** Category-tinted Booru tag chip. Renders as a button when interactive. */
export function TagChip({
  tag,
  label,
  active,
  size = "sm",
  showCategory = false,
  count,
  onClick,
  onRemove,
  className,
  title,
}: TagChipProps) {
  const negated = tag.startsWith("-");
  const raw = negated ? tag.slice(1) : tag;
  const category = tagCategory(raw);
  const body = label ?? tagBody(raw);

  const content = (
    <>
      <span aria-hidden className="ng-tag-dot" />
      {negated && <span className="font-semibold opacity-80">−</span>}
      {showCategory && <span className="opacity-60">{category}:</span>}
      <span className="truncate">{body}</span>
      {typeof count === "number" && <span className="ng-num ml-0.5 opacity-60">{count}</span>}
      {onRemove && <X aria-hidden className="h-3 w-3 shrink-0 opacity-70" />}
    </>
  );

  const classes = cn(
    "ng-tag inline-flex max-w-full shrink-0 select-none items-center rounded-full font-medium",
    SIZE_CLASS[size],
    negated && "ng-tag-negated",
    active && "ng-tag-active",
    (onClick || onRemove) && "ng-tag-interactive",
    className
  );

  if (onClick || onRemove) {
    return (
      <button
        type="button"
        title={title ?? tag}
        style={tagToneStyle(category)}
        className={classes}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (onRemove) onRemove(tag);
          else onClick?.(tag);
        }}
      >
        {content}
      </button>
    );
  }

  return (
    <span title={title ?? tag} style={tagToneStyle(category)} className={classes}>
      {content}
    </span>
  );
}
