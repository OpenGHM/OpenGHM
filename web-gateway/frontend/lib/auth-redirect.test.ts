import { describe, expect, it } from "vitest";
import { safeRedirectUrl, withSafeCallbackUrl } from "./auth-redirect";

const BASE = "https://gw.example.org";

describe("safeRedirectUrl (NextAuth redirect callback)", () => {
  it("keeps same-origin relative paths and same-origin absolute urls", () => {
    expect(safeRedirectUrl("/dashboard/profile?x=1", BASE)).toBe(`${BASE}/dashboard/profile?x=1`);
    expect(safeRedirectUrl(`${BASE}/admin/jobs?status=FAILED`, BASE)).toBe(`${BASE}/admin/jobs?status=FAILED`);
  });
  it("sends everything else to the site root without throwing", () => {
    for (const bad of [
      "javascript:alert(1)",
      "data:text/html,x",
      "ftp://x",
      "http://[",
      "//",
      "//evil.example",
      "/\\evil.example",
      "https://evil.example/x",
      "",
      "/a\nb",
    ])
      expect(safeRedirectUrl(bad, BASE)).toBe(BASE);
  });
});

describe("withSafeCallbackUrl", () => {
  const rebuild = (url: string, init: RequestInit) => new Request(url, init);
  const run = (url: string, headers: Record<string, string> = {}) =>
    withSafeCallbackUrl(new Request(url, { headers }), rebuild);

  it("drops a callbackUrl that Auth.js would answer 500 for", () => {
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "ftp://x", "http://[", "//"]) {
      const out = run(`https://gw.example.org/api/auth/signin?x=1&callbackUrl=${encodeURIComponent(bad)}`);
      expect(new URL(out.url).searchParams.has("callbackUrl")).toBe(false);
      expect(new URL(out.url).searchParams.get("x")).toBe("1");
    }
  });
  it("leaves a usable one, and a request without one, as it is", () => {
    for (const ok of ["/dashboard", "https://gw.example.org/x", "//evil.example"]) {
      const req = new Request(`https://gw.example.org/api/auth/signin?callbackUrl=${encodeURIComponent(ok)}`);
      expect(withSafeCallbackUrl(req, rebuild)).toBe(req);
    }
    const plain = new Request("https://gw.example.org/api/auth/session");
    expect(withSafeCallbackUrl(plain, rebuild)).toBe(plain);
  });
  it("drops an unusable callback-url cookie and keeps the others", () => {
    const out = run("https://gw.example.org/api/auth/signin", {
      cookie: `a=1; authjs.callback-url=${encodeURIComponent("javascript:x")}; b=2`,
    });
    expect(out.headers.get("cookie")).toBe("a=1; b=2");
    const good = run("https://gw.example.org/api/auth/signin", {
      cookie: `authjs.callback-url=${encodeURIComponent("https://gw.example.org/x")}`,
    });
    expect(good.headers.get("cookie")).toContain("authjs.callback-url");
  });
});
