"use client";

import { Suspense, useEffect, useState } from "react";
import { AuthFormSkeleton } from "@/components/auth/auth-loading";
import { signIn, getProviders } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AuthNotice } from "@/components/auth/auth-shell";
import { safeCallbackUrl } from "@/lib/auth-redirect";
import { CONTACT_EMAIL } from "@/lib/contact";

type DevAccount = { label: string; email: string; password: string };

const SSO_REFUSALS: Record<string, string> = {
  deactivated: "This account has been deactivated. Contact an administrator.",
  conflict:
    "This email's OpenGHM account is connected to a different CILogon identity. Sign in with that one.",
  failed: "CILogon sign-in didn't work. Try again, or sign in with your email and password.",
};

/**
 * What a refused password sign-in says. `code` is the one lib/auth.ts's
 * authorize() sets when the backend named a reason; anything else, a wrong
 * email and a wrong password alike, gets the same line so the form cannot be
 * used to find out which addresses have accounts.
 */
function passwordSignInError(code: string | null | undefined): string {
  switch (code) {
    case "deactivated":
      return `This account is deactivated. Contact the OpenGHM team at ${CONTACT_EMAIL}.`;
    case "rate_limited":
      return "Too many attempts. Sign in from a device you have used before, reset your password, or try again in 15 minutes.";
    default:
      return "Invalid email or password.";
  }
}

function SignInFormInner({ devAccounts }: { devAccounts: DevAccount[] }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const router = useRouter();
  const searchParams = useSearchParams();
  const registered = searchParams.get("registered");
  const reset = searchParams.get("reset");
  const passwordChanged = searchParams.get("passwordChanged");
  // Why a CILogon sign-in was refused (lib/auth.ts `signIn` sends it here),
  // or NextAuth's own `error` when it failed before that callback ran — e.g.
  // CILogon answering the callback with `error=token_expired` after its login
  // page was left open too long.
  const ssoRefusal =
    SSO_REFUSALS[searchParams.get("sso") ?? ""] ??
    (searchParams.get("error") ? SSO_REFUSALS.failed : undefined);
  // Same-origin relative paths only — never follow an arbitrary URL.
  const callbackUrl = safeCallbackUrl(searchParams.get("callbackUrl"));
  const [cilogonEnabled, setCilogonEnabled] = useState(false);

  // Checked via the live provider list rather than a NEXT_PUBLIC_ env var:
  // this project's Dockerfile has no build-arg plumbing, so NEXT_PUBLIC_
  // values would be frozen at image-build time and couldn't reflect a
  // CILOGON_CLIENT_ID set later at deploy time. /api/auth/providers is
  // computed by the server on every request from the actual env, so this
  // works correctly however CILogon ends up configured.
  useEffect(() => {
    getProviders().then((providers) => setCilogonEnabled(!!providers?.cilogon));
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");

    const result = await signIn("credentials", {
      email,
      password,
      redirect: false,
    });

    if (result?.error) {
      setError(passwordSignInError(result.code));
    } else {
      router.push(callbackUrl);
    }
    setLoading(false);
  }

  async function handleDevLogin(devEmail: string, devPassword: string) {
    setLoading(true);
    setError("");
    const result = await signIn("credentials", {
      email: devEmail,
      password: devPassword,
      redirect: false,
    });
    if (result?.error) {
      setError("Dev login failed.");
      setLoading(false);
    } else {
      router.push(callbackUrl);
    }
  }

  return (
    <div className="space-y-5">
      {registered && (
        <AuthNotice tone="success">
          Account created. Sign in, and verify your email address with the link we sent you before
          you run simulations.
        </AuthNotice>
      )}
      {reset && (
        <AuthNotice tone="success">Password reset. Please sign in with your new password.</AuthNotice>
      )}
      {passwordChanged && (
        <AuthNotice tone="success">Your password was changed. Sign in with the new password.</AuthNotice>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="email">Email</Label>
          <Input
            id="email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            required
            autoComplete="email"
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="password">Password</Label>
          <Input
            id="password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
            required
            autoComplete="current-password"
          />
        </div>
        <p className="text-right text-sm">
          <Link
            href="/auth/forgot-password"
            className="font-medium text-primary hover:underline"
          >
            Forgot password?
          </Link>
        </p>
        {(error || ssoRefusal) && (
          <p role="alert" className="text-sm text-destructive">
            {error || ssoRefusal}
          </p>
        )}
        <Button type="submit" size="xl" className="w-full" disabled={loading}>
          {loading ? "Signing in..." : "Sign In"}
        </Button>
      </form>

      <div className="relative">
        <div className="absolute inset-0 flex items-center">
          <span className="w-full border-t border-border" />
        </div>
        <div className="relative flex justify-center text-xs uppercase">
          <span className="bg-card px-3 font-mono tracking-[0.06em] text-muted-foreground">or</span>
        </div>
      </div>

      {cilogonEnabled ? (
        <Button
          type="button"
          variant="outline"
          size="xl"
          className="w-full"
          disabled={loading}
          onClick={() => signIn("cilogon", { callbackUrl })}
        >
          Sign in with CILogon
        </Button>
      ) : (
        <Button
          variant="outline"
          size="xl"
          className="w-full opacity-50 cursor-not-allowed"
          disabled
          title="CILogon sign-in is not available on this server"
        >
          Sign in with CILogon
        </Button>
      )}

      {devAccounts.length > 0 && (
        <div className="space-y-2.5 rounded-xl border border-dashed border-warning/40 bg-warning/5 p-3.5">
          <p className="font-mono text-xs tracking-[0.06em] text-warning uppercase">
            Dev quick login
          </p>
          <div className="flex gap-2">
            {devAccounts.map((acc) => (
              <Button
                key={acc.label}
                type="button"
                variant="outline"
                size="sm"
                className="flex-1 border-warning/30 text-xs text-warning hover:bg-warning/10 hover:text-warning"
                disabled={loading}
                onClick={() => handleDevLogin(acc.email, acc.password)}
              >
                {acc.label}
              </Button>
            ))}
          </div>
        </div>
      )}

      <p className="text-center text-sm text-muted-foreground">
        Don&apos;t have an account?{" "}
        <Link
          href="/auth/register"
          className="font-medium text-primary hover:underline"
        >
          Create one
        </Link>
      </p>
    </div>
  );
}

// A thin client wrapper so the caller (a server component) never needs
// "use client" itself, and useSearchParams() gets the Suspense boundary it requires.
export function SignInForm({ devAccounts }: { devAccounts: DevAccount[] }) {
  return (
    <Suspense fallback={<AuthFormSkeleton />}>
      <SignInFormInner devAccounts={devAccounts} />
    </Suspense>
  );
}
