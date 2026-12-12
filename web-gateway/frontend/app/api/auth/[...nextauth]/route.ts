import { handlers } from "@/lib/auth";
import { withSafeCallbackUrl } from "@/lib/auth-redirect";
import { NextRequest } from "next/server";

// Auth.js rejects an unparsable `callbackUrl` with a 500 before its redirect
// callback runs, so the request is cleaned first (lib/auth-redirect.ts).
const clean = (req: NextRequest) =>
  withSafeCallbackUrl(req, (url, init) => new NextRequest(url, init as ConstructorParameters<typeof NextRequest>[1]));

export const GET = (req: NextRequest) => handlers.GET(clean(req));
export const POST = (req: NextRequest) => handlers.POST(clean(req));
