import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { authMeQueryOptions } from "@/lib/queries";
import type { User, UserPreferences } from "@/lib/types";

interface AuthContextValue {
  user: User | null;
  authenticated: boolean;
  allowGuestView: boolean;
  registrationMode: "closed" | "open" | "invite";
  loading: boolean;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
  updatePreferences: (patch: Partial<UserPreferences>) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const DEFAULT_PREFS: UserPreferences = {
  view_fit: "fill",
  show_r18: false,
  show_r18g: false,
  show_ai: true,
};

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const meQuery = useQuery({
    ...authMeQueryOptions(),
    retry: false,
  });

  const value = useMemo<AuthContextValue>(
    () => ({
      user: meQuery.data?.user ?? null,
      authenticated: Boolean(meQuery.data?.authenticated),
      allowGuestView: meQuery.data?.allow_guest_view ?? true,
      registrationMode: meQuery.data?.registration_mode ?? "closed",
      loading: meQuery.isLoading,
      refresh: async () => {
        await queryClient.invalidateQueries({ queryKey: ["auth", "me"] });
      },
      logout: async () => {
        await api.logout();
        await queryClient.invalidateQueries({ queryKey: ["auth", "me"] });
        await queryClient.invalidateQueries({ queryKey: ["assets"] });
      },
      updatePreferences: async (patch) => {
        const current = meQuery.data?.user?.preferences ?? DEFAULT_PREFS;
        const next: UserPreferences = { ...current, ...patch };
        await api.updatePreferences(next);
        await queryClient.invalidateQueries({ queryKey: ["auth", "me"] });
        await queryClient.invalidateQueries({ queryKey: ["assets"] });
        await queryClient.invalidateQueries({ queryKey: ["timeline"] });
      },
    }),
    [meQuery.data, meQuery.isLoading, queryClient]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within AuthProvider");
  }
  return ctx;
}
