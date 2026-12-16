import "@nayaccr/theme/tokens.css";
import "@nayaccr/ui/styles.css";
import "./styles/globals.css";
import "@nayaccr/theme/effects.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { NyaThemeProvider, ToastProvider } from "@nayaccr/ui";
import { FirstLoginGuard } from "@/components/auth/first-login-modal";
import { NyaPaneRendererProvider } from "@/components/layout/embedded-pane";
import { AuthProvider } from "@/components/providers/auth-provider";
import { LocaleProvider } from "@/components/providers/locale-provider";
import { createAppQueryClient } from "@/lib/queries";
import { createAppRouter } from "./router";

const queryClient = createAppQueryClient();
const router = createAppRouter(queryClient);

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element #root not found");
}

createRoot(rootElement).render(
  <StrictMode>
    <NyaThemeProvider defaultTheme="system" defaultAccent="cyan">
      <LocaleProvider>
        <ToastProvider>
          <QueryClientProvider client={queryClient}>
            <AuthProvider>
              <NyaPaneRendererProvider>
                <RouterProvider router={router} />
              </NyaPaneRendererProvider>
              <FirstLoginGuard />
            </AuthProvider>
          </QueryClientProvider>
        </ToastProvider>
      </LocaleProvider>
    </NyaThemeProvider>
  </StrictMode>
);
