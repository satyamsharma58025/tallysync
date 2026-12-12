"use client";

import { useCallback, useState, type FormEvent } from "react";
import { apiKeyScopes } from "@/api-keys/schemas";

type KeyRecord = {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  lastUsedIp: string | null;
  revokedAt: string | null;
};

const scopeLabels: Record<(typeof apiKeyScopes)[number], string> = {
  "documents:write": "Upload documents",
  "documents:read": "Read document status",
  "results:read": "Read extraction results",
  "deliveries:read": "Read delivery events",
};

export function ApiKeyManager({ initialKeys }: { initialKeys: KeyRecord[] }) {
  const [keys, setKeys] = useState<KeyRecord[]>(initialKeys);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>(["documents:write", "documents:read"]);
  const [newToken, setNewToken] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const loadKeys = useCallback(async () => {
    const response = await fetch("/api/api-keys");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? "Unable to load API keys.");
    setKeys(data.keys);
  }, []);

  async function createKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNewToken("");
    try {
      const response = await fetch("/api/api-keys", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, scopes }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to create API key.");
      setNewToken(data.key.token);
      setName("");
      await loadKeys();
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : "Unable to create API key.");
    } finally {
      setBusy(false);
    }
  }

  async function keyAction(id: string, action: "revoke" | "rotate") {
    setBusy(true);
    setError("");
    setNewToken("");
    try {
      const response = await fetch(
        action === "rotate" ? `/api/api-keys/${id}/rotate` : `/api/api-keys/${id}`,
        { method: action === "rotate" ? "POST" : "PATCH" },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? `Unable to ${action} API key.`);
      if (action === "rotate") setNewToken(data.key.token);
      await loadKeys();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : `Unable to ${action} API key.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="integration-setup api-key-manager">
      <h2>Create an API key</h2>
      <p>Keys are shown once. Store them in your own secret manager; never commit them to source control.</p>
      <form onSubmit={createKey}>
        <label>
          Key name
          <input value={name} onChange={(event) => setName(event.target.value)} required maxLength={120} />
        </label>
        <fieldset>
          <legend>Permissions</legend>
          {apiKeyScopes.map((scope) => (
            <label className="api-key-scope" key={scope}>
              <input
                type="checkbox"
                checked={scopes.includes(scope)}
                onChange={(event) => setScopes((current) => event.target.checked
                  ? [...current, scope]
                  : current.filter((value) => value !== scope))}
              />
              {scopeLabels[scope]}
            </label>
          ))}
        </fieldset>
        <button type="submit" disabled={busy || scopes.length === 0}>Create key</button>
      </form>
      {newToken && (
        <div className="api-key-once">
          <strong>Copy this key now; it cannot be viewed again.</strong>
          <code>{newToken}</code>
          <button type="button" onClick={() => void navigator.clipboard.writeText(newToken)}>Copy key</button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <h2>Existing keys</h2>
      {keys.length ? (
        <div className="connection-list">
          {keys.map((key) => (
            <article key={key.id}>
              <div>
                <strong>{key.name} · {key.prefix}… {key.revokedAt ? "· Revoked" : ""}</strong>
                <span>
                  {key.scopes.join(", ")} · Last used {key.lastUsedAt
                    ? `${new Date(key.lastUsedAt).toLocaleString()}${key.lastUsedIp ? ` from ${key.lastUsedIp}` : ""}`
                    : "never"}
                </span>
              </div>
              {!key.revokedAt && (
                <div className="api-key-actions">
                  <button type="button" disabled={busy} onClick={() => void keyAction(key.id, "rotate")}>Rotate</button>
                  <button type="button" disabled={busy} onClick={() => void keyAction(key.id, "revoke")}>Revoke</button>
                </div>
              )}
            </article>
          ))}
        </div>
      ) : <p>No API keys yet.</p>}
    </div>
  );
}
