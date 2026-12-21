// Read-only access to a Jellyfin server through its public HTTP API. Every request is a GET; the API key travels only
// in the Authorization header, never in a URL, an error or a log line.

// biome-ignore lint/suspicious/noExplicitAny: the server's answers are read field by field
export type Row = Record<string, any>;
export type Get = (path: string, query?: Record<string, string | number | boolean>) => Promise<Row>;

export function jellyfin(url: string, key: string, fetcher: typeof fetch = fetch): Get {
  if (!/^[\w-]+$/.test(key)) throw new Error("the API key file holds something that is not an API key");
  const base = url.replace(/\/+$/, "");
  return async (path, query = {}) => {
    const qs = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]));
    const res = await fetcher(`${base}${path}${qs.size ? `?${qs}` : ""}`, {
      method: "GET",
      headers: { accept: "application/json", authorization: `MediaBrowser Client="jellyfin-to-catodi", Token="${key}"` },
      redirect: "error",
    });
    if (!res.ok) throw new Error(`GET ${path}: HTTP ${res.status}`);
    return res.json();
  };
}

/** Every row of a paged item list. */
export async function all(get: Get, path: string, query: Record<string, string | number | boolean> = {}) {
  const out: Row[] = [];
  for (;;) {
    const page = await get(path, { ...query, startIndex: out.length, limit: 500 });
    const rows: Row[] = page.Items ?? [];
    out.push(...rows);
    if (rows.length < 500) return out;
  }
}
