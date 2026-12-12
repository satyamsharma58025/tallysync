"use client";

import { useState, type FormEvent } from "react";

type InboxSettings = {
  id: string;
  address: string;
  allowedSenders: string[];
  enabled: boolean;
  replyWithStatus: boolean;
};

export function InboundEmailManager({
  initialInbox,
  configured,
}: {
  initialInbox: InboxSettings | null;
  configured: boolean;
}) {
  const [inbox, setInbox] = useState(initialInbox);
  const [senders, setSenders] = useState(initialInbox?.allowedSenders.join("\n") ?? "");
  const [enabled, setEnabled] = useState(initialInbox?.enabled ?? true);
  const [reply, setReply] = useState(initialInbox?.replyWithStatus ?? false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function createInbox() {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/email/inbox", { method: "POST" });
      const data = await response.json() as { inbox?: InboxSettings; error?: string };
      if (!response.ok || !data.inbox) throw new Error(data.error ?? "Unable to create inbound email address.");
      setInbox(data.inbox);
      setSenders(data.inbox.allowedSenders.join("\n"));
      setMessage("Inbound address created. Configure your mail provider to deliver signed RFC822 messages to this API.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to create inbound email address.");
    } finally {
      setBusy(false);
    }
  }

  async function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const allowedSenders = senders.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
      const response = await fetch("/api/email/inbox", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ allowedSenders, enabled, replyWithStatus: reply }),
      });
      const data = await response.json() as { inbox?: InboxSettings; error?: string };
      if (!response.ok || !data.inbox) throw new Error(data.error ?? "Unable to save inbound email settings.");
      setInbox(data.inbox);
      setMessage("Inbound email settings saved.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to save inbound email settings.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="integration-setup inbound-email-manager">
      <h2>Inbound email</h2>
      <p>Accept signed email-provider webhooks, allowlisted senders and supported document attachments.</p>
      {!configured && <p role="status">Configure INBOUND_EMAIL_DOMAIN and INBOUND_EMAIL_WEBHOOK_SECRET to enable this feature.</p>}
      {inbox ? (
        <>
          <label>
            Workspace intake address
            <input value={inbox.address} readOnly aria-label="Workspace intake address" />
          </label>
          <form onSubmit={saveSettings}>
            <label>
              Allowed sender addresses (one per line)
              <textarea
                value={senders}
                onChange={(event) => setSenders(event.target.value)}
                placeholder="sender@example.com"
                aria-label="Allowed sender addresses"
                required
              />
            </label>
            <label className="api-key-scope">
              <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
              Accept incoming email
            </label>
            <label className="api-key-scope">
              <input type="checkbox" checked={reply} onChange={(event) => setReply(event.target.checked)} />
              Reply with attachment processing status
            </label>
            <button type="submit" disabled={busy}>Save email settings</button>
          </form>
        </>
      ) : (
        <button type="button" disabled={busy || !configured} onClick={() => void createInbox()}>
          Create intake address
        </button>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
