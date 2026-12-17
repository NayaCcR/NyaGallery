import { QueryClient, queryOptions } from "@tanstack/react-query";
import { api } from "@/lib/api";

export function createAppQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: 1,
        staleTime: 15_000,
        refetchOnWindowFocus: false,
      },
    },
  });
}

export function setupStatusQueryOptions() {
  return queryOptions({
    queryKey: ["setup", "status"],
    queryFn: () => api.setupStatus(),
    staleTime: 30_000,
  });
}

export function authMeQueryOptions() {
  return queryOptions({
    queryKey: ["auth", "me"],
    queryFn: () => api.me(),
    staleTime: 30_000,
  });
}
