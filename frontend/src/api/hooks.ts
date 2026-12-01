import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useAuth } from "../auth/AuthContext";
import { api } from "./client";
import type { Analyst } from "./types";

/** Active analysts (id and name only) for assignment and second review. */
export function useAnalysts() {
  const { can } = useAuth();
  return useQuery({
    queryKey: ["analysts"],
    queryFn: () => api<Analyst[]>("/users/analysts"),
    enabled: can("alerts:read"),
    staleTime: 60_000,
  });
}

/**
 * A POST against a work item. On success the returned detail replaces the cached one;
 * on a stale-version conflict the item is refetched so the user sees the current state.
 */
export function useAction<TDetail>(detailKey: unknown[], invalidate: unknown[][] = []) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) => api<TDetail>(path, { method: "POST", body: body ?? {} }),
    onSuccess: (data) => {
      if (data && typeof data === "object" && "id" in data) qc.setQueryData(detailKey, data);
      else void qc.invalidateQueries({ queryKey: detailKey });
      for (const key of invalidate) void qc.invalidateQueries({ queryKey: key });
    },
    onError: () => {
      void qc.invalidateQueries({ queryKey: detailKey });
    },
  });
}
