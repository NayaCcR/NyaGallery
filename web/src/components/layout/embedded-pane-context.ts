import { createContext, useContext, type ReactNode } from "react";
import type { AppShellPaneRenderProps } from "@nayaccr/ui";

export type PaneRenderer = (props: AppShellPaneRenderProps) => ReactNode;

export const EmbeddedPaneContext = createContext(false);
export const PaneRendererContext = createContext<PaneRenderer | undefined>(undefined);

export function useIsEmbeddedPane(): boolean {
  return useContext(EmbeddedPaneContext);
}

export function usePaneRenderer(): PaneRenderer | undefined {
  return useContext(PaneRendererContext);
}
