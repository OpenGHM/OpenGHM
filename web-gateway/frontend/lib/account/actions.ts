"use server";

import { cookies } from "next/headers";
import { getApiClient } from "@/lib/api-client";
import { auth } from "@/lib/auth";
import { SSO_CONNECT_COOKIE, SSO_CONNECT_MAX_AGE_SECONDS, connectCookieValue } from "@/lib/sso-connect";
import { refusalMessage } from "@/lib/account/refusal";
import type { UserProfile } from "@/lib/account/types";

/**
 * The signed-in user's profile, or the error the read failed with. The profile
 * page needs the difference between a 401 (the backend no longer accepts the
 * session: sign in again) and any other failure (say so, keep the page).
 */
export async function fetchMeOrThrow(): Promise<UserProfile> {
  const client = await getApiClient();
  const res = await client.get<UserProfile>("/api/v1/users/me");
  return res.data;
}

export async function fetchMe(): Promise<UserProfile | null> {
  try {
    return await fetchMeOrThrow();
  } catch {
    return null;
  }
}

export async function updateMe(
  updates: { name?: string; organization?: string | null }
): Promise<{ ok: boolean; message?: string; profile?: UserProfile }> {
  try {
    const client = await getApiClient();
    const res = await client.patch<UserProfile>("/api/v1/users/me", updates);
    return { ok: true, profile: res.data };
  } catch (err) {
    return { ok: false, message: refusalMessage(err, "Update failed.") };
  }
}

/**
 * The backend reissues tokens for the calling session on success, but the
 * frontend doesn't consume them here — simpler and safer to have the user
 * sign in again with their new password than to splice fresh tokens into
 * an already-issued NextAuth session. Callers should signOut() after a
 * successful result.
 */
export async function changePassword(
  currentPassword: string,
  newPassword: string
): Promise<{ ok: boolean; message?: string }> {
  try {
    const client = await getApiClient();
    await client.post("/api/v1/auth/change-password", {
      current_password: currentPassword,
      new_password: newPassword,
    });
    return { ok: true };
  } catch (err) {
    // A string for the refusals the route raises (wrong current password); a
    // list of field errors when the backend rejects the new password itself.
    const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data
      ?.detail;
    const rule = Array.isArray(detail) ? (detail[0] as { msg?: unknown } | undefined)?.msg : null;
    return {
      ok: false,
      message:
        typeof detail === "string"
          ? detail
          : typeof rule === "string"
            ? `Password: ${rule}.`
            : "Failed to change password.",
    };
  }
}

/**
 * The first half of connecting CILogon from the profile: asks the backend for
 * a connect intent and leaves its token in an httpOnly cookie for the CILogon
 * callback to pick up (lib/auth.ts `signIn`). The caller then starts the
 * CILogon sign-in itself — a server action cannot, it has to navigate the
 * browser.
 *
 * `sameSite: "lax"` is what lets the cookie come back: CILogon redirects the
 * browser to the callback as a cross-site top-level navigation, which "strict"
 * would not send it on.
 */
export async function connectCilogon(): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const userId = (await auth())?.user?.id;
    if (!userId) return { ok: false, message: "Sign in again, then connect CILogon." };
    const client = await getApiClient();
    const res = await client.post<{ connect_token: string }>("/api/v1/auth/sso-connect-intent");
    const publicUrl = process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? "";
    (await cookies()).set(SSO_CONNECT_COOKIE, connectCookieValue(userId, res.data.connect_token), {
      httpOnly: true,
      sameSite: "lax",
      secure: publicUrl.startsWith("https://"),
      path: "/",
      maxAge: SSO_CONNECT_MAX_AGE_SECONDS,
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, message: refusalMessage(err, "Could not start connecting CILogon.") };
  }
}

/** Disconnects the CILogon identity. The backend refuses it while the account
 *  has no password, since CILogon would then be its only way in. */
export async function disconnectCilogon(): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const client = await getApiClient();
    await client.delete("/api/v1/users/me/sso");
    return { ok: true };
  } catch (err) {
    return { ok: false, message: refusalMessage(err, "Could not disconnect CILogon.") };
  }
}
