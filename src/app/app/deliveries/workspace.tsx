"use client";

import { useMemo, useState } from "react";

interface DeliveryItem {
  id: string;
  runId: string;
  connectionName: string;
  connectorId: string;
  status: string;
  attempts: number;
  errorCode: string | null;
  errorMessage: string | null;
  nextRetryAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface DeliveryHistory {
  deliveryId: string;
  attempt: number;
  status: string;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
}

export function DeliveryLogWorkspace({
  initialItems,
  history,
  canManage,
}: {
  initialItems: DeliveryItem[];
  history: DeliveryHistory[];
  canManage: boolean;
}) {
  const [items, setItems] = useState(initialItems);
  const [status, setStatus] = useState("");
  const [connection, setConnection] = useState("");
  const [expanded, setExpanded] = useState<string>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const connections = useMemo(
    () => [...new Set(items.map((item) => item.connectionName))].sort(),
    [items],
  );
  const filtered = items.filter((item) =>
    (!status || item.status === status)
    && (!connection || item.connectionName === connection),
  );

  async function updateDelivery(id: string, action: "retry" | "discard") {
    setError("");
    setMessage("");
    try {
      const response = await fetch(`/api/deliveries/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const result = await response.json() as { error?: string; status?: string };
      if (!response.ok) throw new Error(result.error ?? "Unable to update delivery.");
      setItems((current) => current.map((item) => item.id === id
        ? { ...item, status: result.status ?? item.status, updatedAt: new Date().toISOString() }
        : item));
      setMessage(`Delivery ${action === "retry" ? "queued for retry" : "discarded"}.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to update delivery.");
    }
  }

  return (
    <section className="delivery-log">
      <div className="delivery-filters">
        <label>
          <span>Status</span>
          <select value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">All statuses</option>
            {["queued", "sending", "delivered", "failed", "dead"].map((value) => (
              <option key={value} value={value}>{value}</option>
            ))}
          </select>
        </label>
        <label>
          <span>Connection</span>
          <select value={connection} onChange={(event) => setConnection(event.target.value)}>
            <option value="">All connections</option>
            {connections.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <button type="button" className="filter-reset" onClick={() => {
          setStatus("");
          setConnection("");
        }}>Reset filters</button>
      </div>
      {message && <p className="lookup-message" role="status">{message}</p>}
      {error && <p className="mapping-error" role="alert">{error}</p>}
      {filtered.length ? (
        <div className="delivery-table">
          {filtered.map((item) => {
            const itemHistory = history.filter((entry) => entry.deliveryId === item.id);
            const open = expanded === item.id;
            return (
              <article key={item.id}>
                <button type="button" className="delivery-row" onClick={() => setExpanded(open ? undefined : item.id)}>
                  <strong>{item.connectionName}</strong>
                  <span>{item.connectorId}</span>
                  <span className={`delivery-status ${item.status}`}>{item.status}</span>
                  <span>{item.attempts} attempt(s)</span>
                  <time dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleString()}</time>
                </button>
                {open && (
                  <div className="delivery-details">
                    <dl>
                      <dt>Run</dt><dd><code>{item.runId}</code></dd>
                      <dt>Next retry</dt><dd>{item.nextRetryAt ? new Date(item.nextRetryAt).toLocaleString() : "None"}</dd>
                      <dt>Error</dt><dd>{item.errorCode ? `${item.errorCode}: ${item.errorMessage ?? "No details"}` : "None"}</dd>
                    </dl>
                    {itemHistory.length ? (
                      <ol>
                        {itemHistory.map((entry) => (
                          <li key={`${entry.deliveryId}:${entry.createdAt}:${entry.attempt}`}>
                            <strong>Attempt {entry.attempt}</strong>
                            <span>{entry.status}</span>
                            <time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString()}</time>
                            {entry.errorCode && <code>{entry.errorCode}</code>}
                          </li>
                        ))}
                      </ol>
                    ) : <p>No attempt history.</p>}
                    {canManage && (
                      <div className="delivery-actions">
                        {item.status !== "delivered" && (
                          <button type="button" className="filter-reset" onClick={() => void updateDelivery(item.id, "retry")}>Retry</button>
                        )}
                        {item.status === "dead" && (
                          <button type="button" className="filter-reset" onClick={() => void updateDelivery(item.id, "discard")}>Discard</button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      ) : <section className="app-empty"><h2>No deliveries match</h2><p>Adjust the filters or approved runs to generate deliveries.</p></section>}
    </section>
  );
}
