/**
 * The cookie that tells the backend "this browser has signed in to that email
 * before". It carries the backend's device token (POST /auth/login), a signed
 * claim the backend issues on every password sign-in. With it, the per-email
 * lockout that strangers can trigger does not apply to the owner
 * (web-gateway/backend/app/core/login_throttle.py). httpOnly, so page scripts
 * never see it; a module of its own because lib/auth.ts and its test share the
 * name and the options.
 */
import { createHash } from "node:crypto";

export const DEVICE_COOKIE = "openghm_device";

/** Prefix of the per-account cookies (`openghm_device_<16 hex>`). */
export const DEVICE_COOKIE_PREFIX = "openghm_device_";

/** How many per-account cookies one browser keeps; beyond it the others are dropped. */
export const MAX_DEVICE_COOKIES = 5;

/**
 * One cookie per account, so signing in to a second account in the same browser
 * does not overwrite the first account's token (the backend binds a token to one
 * email, so a single shared cookie would exempt only the last account). The name
 * is a hash of the lowercased email, not the email itself, to keep addresses out
 * of cookie names.
 */
export function deviceCookieName(email: string): string {
  const hex = createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
  return `${DEVICE_COOKIE_PREFIX}${hex.slice(0, 16)}`;
}

/** The email a device token claims, read without verifying it (the backend
 * verifies); only used to decide whether the legacy cookie is this account's. */
export function deviceTokenEmail(token: string): string | null {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
    return typeof payload?.email === "string" ? payload.email : null;
  } catch {
    return null;
  }
}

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
