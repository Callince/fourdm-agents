"use client";
import { useCallback, useEffect, useRef, useState } from "react";

/** Client side of the API contract: every non-2xx carries { error: { code, message, hint?, fields?, requestId } }. */
export class ApiClientError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public hint?: string,
    public fields?: Record<string, string>,
    public requestId?: string,
  ) {
    super(message);
  }
}

async function request<T>(method: string, url: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiClientError(0, "network", "Can't reach the Brand Measurement Manager server", "Check that the app is running and your connection is up.");
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string; hint?: string; fields?: Record<string, string>; requestId?: string } })?.error;
    // The client portal handles its own 401 (it shows its sign-in): clients have no /login.
    if (res.status === 401 && typeof window !== "undefined" && !url.includes("/api/auth/") && !url.includes("/api/portal/")) {
      window.location.href = `/login?next=${encodeURIComponent(window.location.pathname)}`;
    }
    throw new ApiClientError(
      res.status,
      err?.code ?? "http_" + res.status,
      err?.message ?? `Request failed (${res.status})`,
      err?.hint,
      err?.fields,
      err?.requestId,
    );
  }
  return data as T;
}

export const api = {
  get: <T,>(url: string, signal?: AbortSignal) => request<T>("GET", url, undefined, signal),
  post: <T,>(url: string, body?: unknown) => request<T>("POST", url, body ?? {}),
  put: <T,>(url: string, body?: unknown) => request<T>("PUT", url, body ?? {}),
  patch: <T,>(url: string, body?: unknown) => request<T>("PATCH", url, body ?? {}),
  del: <T,>(url: string) => request<T>("DELETE", url),
};

export type ApiState<T> = { data: T | null; error: ApiClientError | null; loading: boolean; reload: () => void; setData: (d: T) => void };

/** Fetch-on-mount with loading / error / reload; optional polling. Pass null to skip. */
export function useApi<T>(url: string | null, opts: { poll?: number } = {}): ApiState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiClientError | null>(null);
  const [loading, setLoading] = useState<boolean>(!!url);
  const [tick, setTick] = useState(0);
  // The URL the current answer is for. `loading` turns on for a new URL (a changed period, say) but not for a poll or a
  // reload of the same one, and `data` keeps the old answer meanwhile, so a page can show either.
  const loadedFor = useRef<string | null>(null);
  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (!url) {
      setLoading(false);
      return;
    }
    const ac = new AbortController();
    if (loadedFor.current !== url) setLoading(true);
    api
      .get<T>(url, ac.signal)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e) => {
        if ((e as Error).name !== "AbortError") setError(e as ApiClientError);
      })
      .finally(() => {
        if (!ac.signal.aborted) {
          setLoading(false);
          loadedFor.current = url;
        }
      });
    return () => ac.abort();
  }, [url, tick]);

  useEffect(() => {
    if (!opts.poll || !url) return;
    const id = setInterval(() => setTick((t) => t + 1), opts.poll);
    return () => clearInterval(id);
  }, [opts.poll, url]);

  return { data, error, loading, reload, setData };
}
