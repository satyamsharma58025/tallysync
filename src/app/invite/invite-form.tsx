"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

export function AcceptInviteForm({ tenantId, token }: { tenantId: string; token: string }) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  async function accept() {
    setBusy(true);
    const response = await fetch("/api/invitations/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tenantId, token }),
    });
    const result: { error?: string; status?: string } = await response.json();
    setBusy(false);
    if (!response.ok) {
      setMessage(result.error ?? "Unable to accept this invitation.");
      return;
    }
    router.push("/app");
  }

  return (
    <>
      <button className="app-primary" type="button" disabled={busy} onClick={accept}>
        {busy ? "Accepting…" : "Accept invitation"}
      </button>
      <p className="auth-notice">{message || <>Need to sign in? <Link href="/sign-in">Go to sign in</Link></>}</p>
    </>
  );
}
