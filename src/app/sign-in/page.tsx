import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { env } from "@/env";
import { APP_CONFIG } from "@/theme";
import { SignInForm } from "./sign-in-form";

async function SignInProviders() {
  await connection();
  return (
    <SignInForm
      emailEnabled={Boolean(env.SMTP_HOST && env.SMTP_FROM)}
      googleEnabled={Boolean(env.AUTH_GOOGLE_ID && env.AUTH_GOOGLE_SECRET)}
      microsoftEnabled={Boolean(env.AUTH_MICROSOFT_ID && env.AUTH_MICROSOFT_SECRET)}
    />
  );
}

export default function SignInPage() {
  return (
    <main className="auth-page">
      <section className="auth-card">
        <Link className="brand" href="/"><span className="brand-mark">D</span>{APP_CONFIG.name}</Link>
        <h1>Welcome back</h1>
        <p>Sign in to your workspace.</p>
        <Suspense fallback={<p className="auth-notice">Loading sign-in methods…</p>}>
          <SignInProviders />
        </Suspense>
      </section>
    </main>
  );
}
