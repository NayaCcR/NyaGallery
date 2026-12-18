import type { ReactNode } from "react";

export type ShellLayoutMode = "sidebar" | "topbar" | "dock";
export type ShellWorkspaceMode = "classic" | "deck";

/** Second-level entry rendered nested under a parent item (sidebar), in flyouts and in dock sub-menus. */
export interface ShellNavChild {
  href: string;
  label: string;
  description?: string;
  icon?: ReactNode;
  /** Optional sub-group heading; consecutive children sharing a group are rendered together. */
  group?: string;
  /** Match the pathname exactly instead of by prefix (use for an "overview" child that equals the parent href). */
  exact?: boolean;
}

export interface ShellNavItem {
  href: string;
  label: string;
  description?: string;
  icon?: ReactNode;
  dock?: boolean;
  children?: ReadonlyArray<ShellNavChild>;
  /** Optional warm-up callback triggered on pointer hover or press before navigation commits. */
  onPrefetch?: () => void;
}

export interface ShellNavGroup {
  id: string;
  label: string;
  items: ReadonlyArray<ShellNavItem>;
}

export function matchHref(pathname: string, href: string, exact = false): boolean {
  const clean = href.split("?")[0] || href;
  if (clean === "/") return pathname === "/";
  if (exact) return pathname === clean || pathname === `${clean}/`;
  return pathname === clean || pathname.startsWith(`${clean}/`);
}

export function isItemActive(pathname: string, item: ShellNavItem): boolean {
  if (matchHref(pathname, item.href)) return true;
  return Boolean(item.children?.some((child) => matchHref(pathname, child.href, child.exact)));
}

/** Longest matching child wins so `/admin/storage` beats the `/admin` overview entry. */
export function findActiveChild(pathname: string, item: ShellNavItem): ShellNavChild | undefined {
  let best: ShellNavChild | undefined;
  for (const child of item.children ?? []) {
    if (!matchHref(pathname, child.href, child.exact)) continue;
    if (!best || child.href.length > best.href.length) best = child;
  }
  return best;
}

export function hasChildren(item: ShellNavItem): boolean {
  return Boolean(item.children && item.children.length > 0);
}

/** Groups consecutive children by their `group` label, preserving order. */
export function groupChildren(children: ReadonlyArray<ShellNavChild>): Array<{ label?: string; items: ShellNavChild[] }> {
  const out: Array<{ label?: string; items: ShellNavChild[] }> = [];
  for (const child of children) {
    const last = out[out.length - 1];
    if (last && last.label === child.group) {
      last.items.push(child);
    } else {
      out.push({ label: child.group, items: [child] });
    }
  }
  return out;
}

/**
 * Flattens children into their parent group so consumers that only understand
 * one level (Deck window titles, quick directory) can still resolve every page.
 */
export function flattenGroups(groups: ReadonlyArray<ShellNavGroup>): ShellNavGroup[] {
  return groups.map((group) => {
    const seen = new Set<string>();
    const items: ShellNavItem[] = [];
    for (const item of group.items) {
      if (!seen.has(item.href)) {
        seen.add(item.href);
        items.push({ href: item.href, label: item.label, description: item.description, icon: item.icon, dock: item.dock });
      }
      for (const child of item.children ?? []) {
        if (seen.has(child.href)) continue;
        seen.add(child.href);
        items.push({
          href: child.href,
          label: child.label,
          description: child.description ?? item.label,
          icon: child.icon ?? item.icon,
        });
      }
    }
    return { id: group.id, label: group.label, items };
  });
}
