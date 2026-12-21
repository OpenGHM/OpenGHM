// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { auth, getBackendAuth } = vi.hoisted(() => ({ auth: vi.fn(), getBackendAuth: vi.fn() }));
vi.mock("@/lib/auth", () => ({ auth }));
vi.mock("@/lib/api-client", () => ({ BACKEND_URL: "http://backend.test", getBackendAuth }));

import { DELETE, GET } from "./route";

const ID = "65f1a2b3c4d5e6f708192a3b";
const context = (id: string) => ({ params: Promise.resolve({ id }) });
const get = (id = ID) => GET(new Request("http://app.test/x"), context(id));
const del = (id = ID) => DELETE(new Request("http://app.test/x", { method: "DELETE" }), context(id));

beforeEach(() => {
  auth.mockReset();
  getBackendAuth.mockReset();
  auth.mockResolvedValue({ user: { role: "admin" } });
  getBackendAuth.mockResolvedValue({ headers: { Authorization: "Bearer t" }, authenticated: true });
});
afterEach(() => vi.unstubAllGlobals());

describe("the email attachment route", () => {
  it.each(["abc", "65F1A2B3C4D5E6F708192A3B", `${ID}0`, "../etc/passwd", ""])(
    "answers 404 without calling the backend when the id is %j",
    async (id) => {
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      expect((await get(id)).status).toBe(404);
      expect((await del(id)).status).toBe(404);
      expect(fetchMock).not.toHaveBeenCalled();
    }
  );

  it("answers 401 without a session and 403 to anyone but an admin, never calling the backend", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    getBackendAuth.mockResolvedValue({ headers: {}, authenticated: false });
    expect((await get()).status).toBe(401);
    getBackendAuth.mockResolvedValue({ headers: { Authorization: "Bearer t" }, authenticated: true });
    auth.mockResolvedValue({ user: { role: "staff" } });
    expect((await get()).status).toBe(403);
    expect((await del()).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers 401 to a visitor and 403 to a non-admin even for an id that is not an attachment's", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    getBackendAuth.mockResolvedValue({ headers: {}, authenticated: false, hadSession: false });
    const res = await get("not-an-id");
    expect(res.status).toBe(401);
    expect(((await res.json()) as { code: string }).code).toBe("not_signed_in");
    expect((await del("not-an-id")).status).toBe(401);
    getBackendAuth.mockResolvedValue({ headers: { Authorization: "Bearer t" }, authenticated: true });
    auth.mockResolvedValue({ user: { role: "staff" } });
    expect((await get("not-an-id")).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("streams the bytes with the token and passes on the type, disposition and policy, and nothing else", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response("PNGDATA", {
        status: 200,
        headers: {
          "content-type": "image/png",
          "content-disposition": 'inline; filename="a.png"',
          "content-length": "7",
          "content-security-policy": "sandbox",
          "set-cookie": "leak=1",
          "x-internal": "no",
        },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const res = await get();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`http://backend.test/api/v1/admin/email/attachments/${ID}`);
    expect(init.headers.Authorization).toBe("Bearer t");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("content-disposition")).toBe('inline; filename="a.png"');
    expect(res.headers.get("content-security-policy")).toBe("sandbox");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("x-internal")).toBeNull();
    expect(await res.text()).toBe("PNGDATA");
  });

  it("passes the backend's 404 on", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ detail: { code: "not_found" } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        })
      )
    );
    const res = await get();
    expect(res.status).toBe(404);
    expect(res.headers.get("content-disposition")).toBeNull();
  });

  it("deletes through the backend with the token and answers its 204, or its 409", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: { code: "attachment_already_sent" } }), {
          status: 409,
          headers: { "content-type": "application/json" },
        })
      );
    vi.stubGlobal("fetch", fetchMock);
    const ok = await del();
    expect(ok.status).toBe(204);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`http://backend.test/api/v1/admin/email/attachments/${ID}`);
    expect(init.method).toBe("DELETE");
    expect(init.headers.Authorization).toBe("Bearer t");
    const refused = await del();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ detail: { code: "attachment_already_sent" } });
  });

  it("answers 502 when the backend cannot be reached", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    expect((await get()).status).toBe(502);
    expect((await del()).status).toBe(502);
  });
});
