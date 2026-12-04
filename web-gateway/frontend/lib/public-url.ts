/**
 * The site's public address, read at request time from the same variable
 * Auth.js uses (`AUTH_URL`, or the older `NEXTAUTH_URL`), so a citation names
 * the deployed site and not whatever address the reader happened to open.
 * Empty when neither is set; the caller then falls back to the browser's own.
 */
export function publicSiteUrl(): string {
  return (process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? "").replace(/\/+$/, "");
}
