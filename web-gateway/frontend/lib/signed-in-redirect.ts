import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { safeCallbackUrl } from "@/lib/auth-redirect";

/**
 * For the sign-in and register pages: someone who is already signed in has nothing to do there, so
 * they go on to `callbackUrl` (only a same-origin path is honoured) or else the workspace. A session
 * whose token could no longer be refreshed is not signed in, or the sign-in page it was sent to would
 * send it straight back.
 */
export async function redirectIfSignedIn(rawCallbackUrl: string | undefined): Promise<void> {
  const session = await auth();
  if (!session?.user || session.error) return;
  redirect(safeCallbackUrl(rawCallbackUrl, "/workspace"));
}
