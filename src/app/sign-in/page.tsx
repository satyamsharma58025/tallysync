import Link from "next/link";
import { APP_CONFIG } from "@/theme";

export default function SignInPage() {
  return (
    <main className="auth-page">
      <form className="auth-card">
        <Link className="brand" href="/"><span className="brand-mark">D</span>{APP_CONFIG.name}</Link>
        <h1>Welcome back</h1>
        <p>Sign in to your workspace.</p>
        <label>Email address<input name="email" type="email" placeholder="you@example.com" required /></label>
        <label>Password<input name="password" type="password" required /></label>
        <button type="submit" className="app-primary">Continue</button>
        <button type="button" className="auth-provider">Continue with Google</button>
        <button type="button" className="auth-provider">Continue with Microsoft</button>
      </form>
    </main>
  );
}
