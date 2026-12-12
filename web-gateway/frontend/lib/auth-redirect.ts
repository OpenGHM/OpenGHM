/**
 * Pure helpers for the sign-in round trip. No imports from next-auth, so the
 * proxy, server components and client components can all use them.
 */

/** `/auth/signin?callbackUrl=<path+query>` — where a signed-out visitor goes. */
export function signInPath(pathWithQuery: string): string {
  return `/auth/signin?callbackUrl=${encodeURIComponent(pathWithQuery)}`;
}

/**
 * A `callbackUrl` is attacker-controllable (it arrives in a link), so only a
 * same-origin relative path is honoured. It must start with a single "/":
 * "//host" and "/\host" are protocol-relative URLs to a browser, and control
 * characters can smuggle one past a naive prefix check.
 */
export function safeCallbackUrl(
  raw: string | null | undefined,
  fallback: string = "/"
): string {
  if (!raw) return fallback;
  if (!raw.startsWith("/")) return fallback;
  if (raw.startsWith("//") || raw.startsWith("/\\")) return fallback;
  if (/[\u0000-\u001f\u007f]/.test(raw)) return fallback;
  return raw;
}

/**
 * NextAuth's `redirect` callback: where a `url` (usually the `callbackUrl`
 * query parameter) may send the browser. Same-origin only, and never anything
 * that fails to parse: the library's default calls `new URL(url)` on it and
 * answers 500 for `//`, `http://[` and the like. Anything else is the site root.
 */
export function safeRedirectUrl(url: string, baseUrl: string): string {
  try {
    if (url.startsWith("/")) {
      const path = safeCallbackUrl(url, "");
      return path ? new URL(path, baseUrl).toString() : baseUrl;
    }
    const target = new URL(url);
    if (
      (target.protocol === "http:" || target.protocol === "https:") &&
      target.origin === new URL(baseUrl).origin
    ) {
      return target.toString();
    }
  } catch {
    // fall through
  }
  return baseUrl;
}

/**
 * Whether Auth.js's own pre-check (`assertConfig`) would accept `value` as a
 * callback URL: it must parse as an http(s) URL. That check runs before the
 * `redirect` callback and answers a 500 when it fails, so the route handler
 * drops such a value first (`withSafeCallbackUrl`). Origin is not judged here;
 * `safeRedirectUrl` does that.
 */
function parsesAsHttpUrl(value: string, origin: string): boolean {
  try {
    return /^https?:/.test(new URL(value, value.startsWith("/") ? origin : undefined).protocol);
  } catch {
    return false;
  }
}

/** The names Auth.js gives its callback-url cookie (plain and `__Secure-`). */
const CALLBACK_COOKIES = ["authjs.callback-url", "__Secure-authjs.callback-url"];

/**
 * A copy of a request to `/api/auth/*` with an unusable `callbackUrl` (query
 * parameter or cookie) removed, so Auth.js falls back to the site root instead
 * of answering 500 (`javascript:`, `data:`, `ftp://`, `http://[`, `//`).
 * Returns the request itself when nothing needs removing.
 */
export function withSafeCallbackUrl<T extends Request>(
  req: T,
  rebuild: (url: string, init: RequestInit) => T
): T {
  const url = new URL(req.url);
  let changed = false;

  const param = url.searchParams.get("callbackUrl");
  if (param !== null && !parsesAsHttpUrl(param, url.origin)) {
    url.searchParams.delete("callbackUrl");
    changed = true;
  }

  const headers = new Headers(req.headers);
  const cookie = headers.get("cookie");
  if (cookie) {
    const kept = cookie.split(/;\s*/).filter((pair) => {
      const eq = pair.indexOf("=");
      const name = eq < 0 ? pair : pair.slice(0, eq);
      if (!CALLBACK_COOKIES.includes(name)) return true;
      let value = "";
      try {
        value = decodeURIComponent(pair.slice(eq + 1));
      } catch {
        return false;
      }
      return parsesAsHttpUrl(value, url.origin);
    });
    if (kept.length !== cookie.split(/;\s*/).length) {
      if (kept.length) headers.set("cookie", kept.join("; "));
      else headers.delete("cookie");
      changed = true;
    }
  }

  if (!changed) return req;
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  return rebuild(url.toString(), {
    method: req.method,
    headers,
    ...(hasBody ? { body: req.body, duplex: "half" } : {}),
  } as RequestInit);
}

/** Rebuilds "path?query" from a page's `searchParams` prop, keeping repeats. */
export function pathWithQuery(
  path: string,
  searchParams: Record<string, string | string[] | undefined> = {}
): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams)) {
    if (value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) qs.append(key, v);
  }
  const query = qs.toString();
  return query ? `${path}?${query}` : path;
}
