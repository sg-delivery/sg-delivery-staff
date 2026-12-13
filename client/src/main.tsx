import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import UpdateBanner from "./UpdateBanner";
import RefreshButton from "./RefreshButton";
import "./theme.css";
import "leaflet/dist/leaflet.css";

// Local QueryClient with the same defaults the space SDK's shared client
// had: 30s stale time, no refetch on window focus, no retries (a failed
// action returns a readable error, not a retry storm). A mutation with no
// onSuccess/onSettled of its own invalidates every query afterwards, so
// lists refresh after a save; a mutation with its own handler only marks
// queries stale without refetching. Invalidated queries are evicted once
// their last observer detaches, so returning to a view fetches fresh data
// instead of hydrating stale cache into one-shot state.
const queryClient = new QueryClient({
  mutationCache: new MutationCache({
    onSuccess: (_data, _variables, _context, mutation) => {
      const meta = mutation.meta as { skipAutoInvalidate?: boolean } | undefined;
      if (meta?.skipAutoInvalidate === true) return;
      if (mutation.options.onSuccess === undefined && mutation.options.onSettled === undefined) {
        void queryClient.invalidateQueries();
      } else {
        void queryClient.invalidateQueries({ refetchType: "none" });
      }
    },
  }),
  defaultOptions: {
    queries: {
      retry: false,
      staleTime: 30_000,
      refetchOnWindowFocus: false,
    },
  },
});
queryClient.getMutationCache().subscribe((event) => {
  const mutation = event.mutation;
  if (!mutation) return;
  const meta = mutation.meta as { skipAutoInvalidate?: boolean } | undefined;
  if (event.type === "updated" && event.action.type === "success" && meta?.skipAutoInvalidate !== true) {
    queryClient.removeQueries({
      type: "inactive",
      predicate: (query) => query.state.isInvalidated,
    });
  }
});
queryClient.getQueryCache().subscribe((event) => {
  if (
    event.type === "observerRemoved" &&
    event.query.getObserversCount() === 0 &&
    event.query.state.isInvalidated
  ) {
    queryClient.getQueryCache().remove(event.query);
  }
});

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("missing #root element");
}

createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
      <UpdateBanner />
      <RefreshButton autoRefresh />
    </QueryClientProvider>
  </StrictMode>,
);
