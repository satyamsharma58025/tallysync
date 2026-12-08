import Link from "next/link";
import { env } from "@/env";
import { APP_CONFIG } from "@/theme";
import { SignInForm } from "./sign-in-form";

export default function SignInPage() {
  return (
    <main className="auth-page">
      <section className="auth-card">
        <Link className="brand" href="/"><span className="brand-mark">D</span>{APP_CONFIG.name}</Link>
        <h1>Welcome back</h1>
        <p>Sign in to your workspace.</p>
        <SignInForm
          emailEnabled={Boolean(env.SMTP_HOST && env.SMTP_FROM)}
          googleEnabled={Boolean(env.AUTH_GOOGLE_ID && env.AUTH_GOOGLE_SECRET)}
          microsoftEnabled={Boolean(env.AUTH_MICROSOFT_ID && env.AUTH_MICROSOFT_SECRET)}
        />
      </section>
    </main>
  );
}
