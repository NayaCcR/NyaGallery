import { Fragment, type ReactNode } from "react";
import { CopyButton } from "@nayaccr/ui";
import { cn } from "@/lib/utils";

function isSafeHref(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/") || trimmed.startsWith("#")) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:";
  } catch {
    return false;
  }
}

// Inline Markdown parser returning safe React nodes (zero innerHTML).
function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let rest = text;
  let idx = 0;

  const pattern =
    /(`[^`\n]+`)|(\*\*[^*\n]+?\*\*)|(__[^_\n]+?__)|(~~[^~\n]+?~~)|(\*[^*\n]+?\*)|(\[([^\]]+)\]\(([^)\s]+)\))/;

  while (rest.length > 0) {
    const match = pattern.exec(rest);
    if (!match) {
      nodes.push(<Fragment key={`${keyPrefix}-t-${idx++}`}>{rest}</Fragment>);
      break;
    }
    if (match.index > 0) {
      nodes.push(<Fragment key={`${keyPrefix}-t-${idx++}`}>{rest.slice(0, match.index)}</Fragment>);
    }

    const token = match[0];
    if (match[1]) {
      nodes.push(
        <code
          key={`${keyPrefix}-c-${idx++}`}
          className="rounded-md border border-border/70 bg-muted/70 px-1.5 py-0.5 font-mono text-[0.86em] text-foreground"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (match[2] || match[3]) {
      nodes.push(
        <strong key={`${keyPrefix}-b-${idx++}`} className="font-semibold text-foreground">
          {renderInline(token.slice(2, -2), `${keyPrefix}-b-${idx}`)}
        </strong>
      );
    } else if (match[4]) {
      nodes.push(
        <del key={`${keyPrefix}-s-${idx++}`} className="text-muted-foreground line-through">
          {renderInline(token.slice(2, -2), `${keyPrefix}-s-${idx}`)}
        </del>
      );
    } else if (match[5]) {
      nodes.push(
        <em key={`${keyPrefix}-i-${idx++}`} className="italic">
          {renderInline(token.slice(1, -1), `${keyPrefix}-i-${idx}`)}
        </em>
      );
    } else if (match[6]) {
      const label = match[7] || "";
      const href = match[8] || "";
      if (isSafeHref(href)) {
        const external = href.startsWith("http://") || href.startsWith("https://");
        nodes.push(
          <a
            key={`${keyPrefix}-a-${idx++}`}
            href={href}
            target={external ? "_blank" : undefined}
            rel={external ? "noopener noreferrer" : undefined}
            className="font-medium text-primary underline decoration-primary/40 underline-offset-4 transition-colors hover:decoration-primary"
          >
            {label}
          </a>
        );
      } else {
        nodes.push(<Fragment key={`${keyPrefix}-u-${idx++}`}>{token}</Fragment>);
      }
    }

    rest = rest.slice(match.index + token.length);
  }
  return nodes;
}

export function MarkdownView({ content, className }: { content: string; className?: string }) {
  const lines = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block (``` or ~~~)
    const fenceMatch = /^(`{3,}|~{3,})\s*([a-zA-Z0-9_+-]*)/.exec(trimmed);
    if (fenceMatch) {
      const fence = fenceMatch[1];
      const lang = fenceMatch[2] || "";
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence)) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const codeText = codeLines.join("\n");
      blocks.push(
        <div key={`code-${i}`} className="my-3 overflow-hidden rounded-xl border border-border/80 bg-muted/50">
          <div className="flex items-center justify-between border-b border-border/60 bg-muted/70 px-3 py-1 text-[11px] text-muted-foreground">
            <span className="font-mono uppercase">{lang || "code"}</span>
            <CopyButton value={codeText} size="sm" variant="ghost" className="h-6 px-1.5" label="" copiedLabel="" />
          </div>
          <pre className="overflow-x-auto p-3.5 font-mono text-xs leading-relaxed text-foreground">
            <code>{codeText}</code>
          </pre>
        </div>
      );
      continue;
    }

    // Horizontal rule
    if (/^([-*_])\1{2,}$/.test(trimmed)) {
      blocks.push(<hr key={`hr-${i}`} className="my-5 border-border/70" />);
      i++;
      continue;
    }

    // Headings
    const headMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headMatch) {
      const level = headMatch[1].length;
      const body = renderInline(headMatch[2].trim(), `h-${i}`);
      const headClasses = [
        "mt-6 mb-3 text-2xl font-bold tracking-tight first:mt-0",
        "mt-5 mb-2.5 border-b border-border/60 pb-1.5 text-xl font-semibold tracking-tight first:mt-0",
        "mt-4 mb-2 text-lg font-semibold first:mt-0",
        "mt-3.5 mb-1.5 text-base font-semibold first:mt-0",
        "mt-3 mb-1 text-sm font-semibold first:mt-0",
        "mt-3 mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground first:mt-0",
      ][level - 1];
      blocks.push(
        <div key={`h-${i}`} role="heading" aria-level={level} className={headClasses}>
          {body}
        </div>
      );
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      blocks.push(
        <blockquote
          key={`bq-${i}`}
          className="my-3 border-l-3 border-primary/50 bg-primary/5 py-2 pl-4 pr-3 text-sm leading-relaxed text-foreground/90 rounded-r-lg"
        >
          {quoteLines.map((ql, qIdx) => (
            <p key={qIdx} className={qIdx > 0 ? "mt-1.5" : undefined}>
              {renderInline(ql, `bq-${i}-${qIdx}`)}
            </p>
          ))}
        </blockquote>
      );
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const listItems: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        listItems.push(lines[i].trim().replace(/^[-*+]\s+/, ""));
        i++;
      }
      blocks.push(
        <ul key={`ul-${i}`} className="my-2.5 list-disc space-y-1.5 pl-5 text-[15px] leading-7">
          {listItems.map((li, lIdx) => (
            <li key={lIdx}>{renderInline(li, `ul-${i}-${lIdx}`)}</li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const listItems: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        listItems.push(lines[i].trim().replace(/^\d+\.\s+/, ""));
        i++;
      }
      blocks.push(
        <ol key={`ol-${i}`} className="my-2.5 list-decimal space-y-1.5 pl-5 text-[15px] leading-7">
          {listItems.map((li, lIdx) => (
            <li key={lIdx}>{renderInline(li, `ol-${i}-${lIdx}`)}</li>
          ))}
        </ol>
      );
      continue;
    }

    // Paragraph (gather consecutive non-special lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^(`{3,}|~{3,})/.test(lines[i].trim()) &&
      !/^#{1,6}\s+/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith(">") &&
      !/^[-*+]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim()) &&
      !/^([-*_])\1{2,}$/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push(
      <p key={`p-${i}`} className="my-2.5 whitespace-pre-wrap text-[15px] leading-7 text-foreground/95">
        {paraLines.map((pl, pIdx) => (
          <Fragment key={pIdx}>
            {pIdx > 0 && <br />}
            {renderInline(pl, `p-${i}-${pIdx}`)}
          </Fragment>
        ))}
      </p>
    );
  }

  return <div className={cn("min-w-0 break-words", className)}>{blocks}</div>;
}
