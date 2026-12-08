"use client";

import { useState, type FormEvent } from "react";
import { signIn } from "next-auth/react";

type Props = {
  emailEnabled: boolean;
  googleEnabled: boolean;
  microsoftEnabled: boolean;
};

export function SignInForm({ emailEnabled, googleEnabled, microsoftEnabled }: Props) {
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function submitEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    const result = await signIn("nodemailer", { email, redirect: false, redirectTo: "/app" });
    setBusy(false);
    setMessage(result?.error ? "Unable to send a sign-in link. Check the email and try again." : "Check your inbox for a secure sign-in link.");
  }

  return (
    <div className="auth-options">
      {emailEnabled && (
        <form onSubmit={submitEmail}>
          <label htmlFor="email">Email address</label>
          <input id="email" name="email" type="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(event) => setEmail(event.target.value)} required />
          <button type="submit" className="app-primary" disabled={busy}>{busy ? "Sending…" : "Email me a sign-in link"}</button>
        </form>
      )}
      {googleEnabled && <button type="button" className="auth-provider" onClick={() => signIn("google", { redirectTo: "/app" })}>Continue with Google</button>}
      {microsoftEnabled && <button type="button" className="auth-provider" onClick={() => signIn("microsoft-entra-id", { redirectTo: "/app" })}>Continue with Microsoft</button>}
      {!emailEnabled && !googleEnabled && !microsoftEnabled && <p className="auth-notice">Sign-in is not configured. Set up an email or OAuth provider in the environment.</p>}
      {message && <p className="auth-notice" role="status">{message}</p>}
    </div>
  );
}
