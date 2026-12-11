/**
 * The cookie that tells the backend "this browser has signed in to that email
 * before". It carries the backend's device token (POST /auth/login), a signed
 * claim the backend issues on every password sign-in. With it, the per-email
 * lockout that strangers can trigger does not apply to the owner
 * (web-gateway/backend/app/core/login_throttle.py). httpOnly, so page scripts
 * never see it; a module of its own because lib/auth.ts and its test share the
 * name and the options.
 */
export const DEVICE_COOKIE = "openghm_device";

/** Mirrors backend DEVICE_TOKEN_TTL (180 days). */
export const DEVICE_COOKIE_MAX_AGE_SECONDS = 180 * 24 * 60 * 60;

export function deviceCookieOptions() {
  const publicUrl = process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? "";
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: publicUrl.startsWith("https://"),
    path: "/",
    maxAge: DEVICE_COOKIE_MAX_AGE_SECONDS,
  };
}
