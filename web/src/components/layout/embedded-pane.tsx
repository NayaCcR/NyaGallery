import { useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import type { AppShellPaneRenderProps } from "@nayaccr/ui";
import {
  EmbeddedPaneContext,
  PaneRendererContext,
  type PaneRenderer,
} from "@/components/layout/embedded-pane-context";
import { createPaneRouter } from "@/router";

function normalizeHref(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "/";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

export function NyaEmbeddedPane({ href, onHrefChange }: AppShellPaneRenderProps) {
  const queryClient = useQueryClient();
  const initialHrefRef = useRef(normalizeHref(href));
  const onHrefChangeRef = useRef(onHrefChange);
  onHrefChangeRef.current = onHrefChange;

  const paneRouter = useMemo(
    () => createPaneRouter(queryClient, initialHrefRef.current),
    [queryClient]
  );

  useEffect(() => {
    const unsubscribe = paneRouter.subscribe("onResolved", ({ toLocation }) => {
      onHrefChangeRef.current(normalizeHref(toLocation.href));
    });
    return unsubscribe;
  }, [paneRouter]);

  useEffect(() => {
    const target = normalizeHref(href);
    const current = normalizeHref(paneRouter.state.location.href);
    if (current !== target) {
      paneRouter.history.push(target);
    }
  }, [href, paneRouter]);

  return (
    <EmbeddedPaneContext.Provider value={true}>
      <RouterProvider router={paneRouter} />
    </EmbeddedPaneContext.Provider>
  );
}

export function NyaPaneRendererProvider({ children }: { children: ReactNode }) {
  const renderPane = useCallback<PaneRenderer>(
    (props) => <NyaEmbeddedPane key={props.paneId} {...props} />,
    []
  );

  return (
    <PaneRendererContext.Provider value={renderPane}>{children}</PaneRendererContext.Provider>
  );
}
