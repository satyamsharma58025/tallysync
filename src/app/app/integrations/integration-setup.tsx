"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";

type ConnectorOption = {
  id: string;
  name: string;
  category: string;
  authType: string;
  configSchema: Record<string, unknown>;
};

export function IntegrationSetup({ connectors }: { connectors: ConnectorOption[] }) {
  const router = useRouter();
  const [connectorId, setConnectorId] = useState(connectors[0]?.id ?? "");
  const [name, setName] = useState("");
  const [config, setConfig] = useState("{}");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const selected = useMemo(
    () => connectors.find((connector) => connector.id === connectorId),
    [connectorId, connectors],
  );

  async function createConnection() {
    setError("");
    setMessage("");
    let parsedConfig: unknown;
    try {
      parsedConfig = JSON.parse(config) as unknown;
    } catch {
      setError("Configuration must be valid JSON.");
      return;
    }
    if (typeof parsedConfig !== "object" || parsedConfig === null || Array.isArray(parsedConfig)) {
      setError("Configuration must be a JSON object.");
      return;
    }

    setPending(true);
    try {
      const response = await fetch("/api/connections", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ connectorId, name, config: parsedConfig }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Unable to create destination.");
      setName("");
      setConfig("{}");
      setMessage("Destination created. Sensitive fields are encrypted and cannot be read back.");
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to create destination.");
    } finally {
      setPending(false);
    }
  }

  if (!connectors.length) return <p className="mapping-error">No connectors are registered.</p>;

  return (
    <section className="integration-setup">
      <h2>Add destination</h2>
      <p>Credentials marked <code>writeOnly</code> are encrypted before storage and are never returned.</p>
      <label>Connector
        <select value={connectorId} onChange={(event) => {
          setConnectorId(event.target.value);
          setConfig("{}");
        }}>
          {connectors.map((connector) => (
            <option key={connector.id} value={connector.id}>{connector.name} · {connector.category}</option>
          ))}
        </select>
      </label>
      <label>Connection name
        <input value={name} maxLength={160} onChange={(event) => setName(event.target.value)} />
      </label>
      <label>Configuration JSON
        <textarea
          aria-label="Configuration JSON"
          value={config}
          onChange={(event) => setConfig(event.target.value)}
          spellCheck={false}
        />
      </label>
      <details>
        <summary>View {selected?.name} configuration schema</summary>
        <pre>{JSON.stringify(selected?.configSchema, null, 2)}</pre>
      </details>
      {message && <p className="lookup-message" role="status">{message}</p>}
      {error && <p className="mapping-error" role="alert">{error}</p>}
      <button type="button" className="app-primary" disabled={pending || !name.trim()} onClick={() => void createConnection()}>
        {pending ? "Creating…" : "Create destination"}
      </button>
    </section>
  );
}
