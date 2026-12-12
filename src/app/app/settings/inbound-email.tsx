"use client";

import { useState, type FormEvent } from "react";

type InboxSettings = {
  id: string;
  address: string;
  allowedSenders: string[];
  provider: "webhook" | "imap";
  imapConfigured: boolean;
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
  const [provider, setProvider] = useState(initialInbox?.provider ?? "webhook");
  const [imapHost, setImapHost] = useState("");
  const [imapUser, setImapUser] = useState("");
  const [imapPassword, setImapPassword] = useState("");
  const [imapMailbox, setImapMailbox] = useState("INBOX");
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
      const imap = [imapHost, imapUser, imapPassword].some(Boolean)
        || (imapMailbox.trim() !== "" && imapMailbox.trim() !== "INBOX")
        ? {
          ...(imapHost ? { host: imapHost } : {}),
          ...(imapUser ? { user: imapUser } : {}),
          ...(imapPassword ? { password: imapPassword } : {}),
          ...(imapMailbox ? { mailbox: imapMailbox } : {}),
        }
        : undefined;
      const response = await fetch("/api/email/inbox", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          allowedSenders,
          enabled,
          replyWithStatus: reply,
          provider,
          ...(imap ? { imap } : {}),
        }),
      });
      const data = await response.json() as { inbox?: InboxSettings; error?: string };
      if (!response.ok || !data.inbox) throw new Error(data.error ?? "Unable to save inbound email settings.");
      setInbox(data.inbox);
      setImapPassword("");
      setMessage(data.inbox.provider === "imap"
        ? "IMAP polling settings saved. Credentials are encrypted at rest."
        : "Inbound email settings saved.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to save inbound email settings.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="integration-setup inbound-email-manager">
      <h2>Inbound email</h2>
      <p>Accept signed email-provider webhooks or poll an IMAP mailbox, with allowlisted senders and supported attachments.</p>
      {!configured && <p role="status">Configure INBOUND_EMAIL_DOMAIN and INBOUND_EMAIL_WEBHOOK_SECRET to enable this feature.</p>}
      {inbox ? (
        <>
          <label>
            Workspace intake address
            <input value={inbox.address} readOnly aria-label="Workspace intake address" />
          </label>
          <form onSubmit={saveSettings}>
            <label>
              Inbound provider
              <select
                value={provider}
                onChange={(event) => setProvider(event.currentTarget.value === "imap" ? "imap" : "webhook")}
                aria-label="Inbound provider"
              >
                <option value="webhook">Signed provider webhook</option>
                <option value="imap">IMAP polling (TLS)</option>
              </select>
            </label>
            {provider === "imap" && (
              <fieldset>
                <legend>IMAP server (TLS on port 993)</legend>
                {inbox.imapConfigured && (
                  <p role="status">IMAP credentials are stored encrypted. Leave fields blank to keep them.</p>
                )}
                <label>
                  Public IMAP hostname
                  <input
                    value={imapHost}
                    onChange={(event) => setImapHost(event.target.value)}
                    placeholder="imap.example.com"
                    aria-label="IMAP hostname"
                    required={!inbox.imapConfigured}
                  />
                </label>
                <label>
                  IMAP username
                  <input
                    value={imapUser}
                    onChange={(event) => setImapUser(event.target.value)}
                    autoComplete="username"
                    aria-label="IMAP username"
                    required={!inbox.imapConfigured}
                  />
                </label>
                <label>
                  IMAP password
                  <input
                    type="password"
                    value={imapPassword}
                    onChange={(event) => setImapPassword(event.target.value)}
                    autoComplete="new-password"
                    aria-label="IMAP password"
                    required={!inbox.imapConfigured}
                  />
                </label>
                <label>
                  Mailbox
                  <input
                    value={imapMailbox}
                    onChange={(event) => setImapMailbox(event.target.value)}
                    aria-label="IMAP mailbox"
                    required={!inbox.imapConfigured}
                  />
                </label>
              </fieldset>
            )}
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
