"use client";

import { useState } from "react";

interface LookupTableSummary {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  entryCount: number;
}

interface LookupEntry {
  key: string;
  value: unknown;
}

async function responseError(response: Response) {
  const body = await response.json() as { error?: string };
  return body.error ?? "The lookup table request failed.";
}

function displayValue(value: unknown) {
  return typeof value === "string" ? value : JSON.stringify(value);
}

export function LookupWorkspace({
  initialTables,
  canManage,
}: {
  initialTables: LookupTableSummary[];
  canManage: boolean;
}) {
  const [tables, setTables] = useState(initialTables);
  const [selectedId, setSelectedId] = useState<string>();
  const [entries, setEntries] = useState<LookupEntry[]>([]);
  const [tableName, setTableName] = useState("");
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function loadEntries(tableId: string) {
    setSelectedId(tableId);
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`/api/lookups/${tableId}`);
      if (!response.ok) throw new Error(await responseError(response));
      const result = await response.json() as { entries: LookupEntry[] };
      setEntries(result.entries);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load lookup entries.");
    } finally {
      setLoading(false);
    }
  }

  async function createTable(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreating(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/lookups", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: tableName }),
      });
      if (!response.ok) throw new Error(await responseError(response));
      const created = await response.json() as LookupTableSummary;
      setTables((current) => [...current, created].sort((a, b) => a.name.localeCompare(b.name)));
      setTableName("");
      setMessage(`Created lookup table “${created.name}”.`);
      await loadEntries(created.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to create lookup table.");
    } finally {
      setCreating(false);
    }
  }

  async function importCsv(event: React.FormEvent<HTMLFormElement>, tableId: string) {
    event.preventDefault();
    const form = event.currentTarget;
    const file = new FormData(form).get("file");
    if (!(file instanceof File) || file.size === 0) {
      setError("Choose a CSV file first.");
      return;
    }
    if (!window.confirm("Importing this CSV replaces every existing entry in this lookup table. Continue?")) {
      return;
    }

    setLoading(true);
    setError("");
    setMessage("");
    try {
      const formData = new FormData();
      formData.set("file", file);
      const response = await fetch(`/api/lookups/${tableId}/import`, {
        method: "POST",
        body: formData,
      });
      if (!response.ok) throw new Error(await responseError(response));
      const result = await response.json() as { imported: number };
      setTables((current) => current.map((table) => table.id === tableId
        ? { ...table, entryCount: result.imported, updatedAt: new Date().toISOString() }
        : table));
      setMessage(`Imported ${result.imported} entries.`);
      await loadEntries(tableId);
      form.reset();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to import lookup CSV.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="lookup-workspace">
      {canManage && (
        <form className="lookup-create-form" onSubmit={createTable}>
          <label htmlFor="lookup-table-name">New lookup table</label>
          <input
            id="lookup-table-name"
            value={tableName}
            onChange={(event) => setTableName(event.target.value)}
            maxLength={120}
            placeholder="e.g. Vendor categories"
            required
          />
          <button type="submit" className="app-primary" disabled={creating}>
            {creating ? "Creating…" : "Create table"}
          </button>
        </form>
      )}

      {message && <p className="lookup-message" role="status">{message}</p>}
      {error && <p className="mapping-error" role="alert">{error}</p>}

      {tables.length ? (
        <div className="lookup-table-list">
          {tables.map((table) => (
            <article key={table.id} className={selectedId === table.id ? "selected" : ""}>
              <div className="lookup-table-heading">
                <div>
                  <h2>{table.name}</h2>
                  <span>{table.entryCount.toLocaleString()} entries · updated {new Date(table.updatedAt).toLocaleString()}</span>
                  <code>{table.id}</code>
                </div>
                <button type="button" className="filter-reset" onClick={() => void loadEntries(table.id)}>
                  {selectedId === table.id ? "Refresh entries" : "View entries"}
                </button>
              </div>
              {canManage && (
                <form className="lookup-import-form" onSubmit={(event) => void importCsv(event, table.id)}>
                  <label htmlFor={`lookup-csv-${table.id}`}>Replace entries from CSV</label>
                  <input id={`lookup-csv-${table.id}`} type="file" name="file" accept=".csv,text/csv" />
                  <small>UTF-8 CSV with a header row: key,value. Maximum 2 MB and 10,000 rows.</small>
                  <button type="submit" className="filter-reset" disabled={loading}>Import CSV</button>
                </form>
              )}
              {selectedId === table.id && (
                <div className="lookup-entry-view">
                  {loading ? <p>Loading entries…</p> : entries.length ? (
                    <div className="lookup-entry-scroll">
                      <table>
                        <thead><tr><th>Key</th><th>Value</th></tr></thead>
                        <tbody>
                          {entries.map((entry) => (
                            <tr key={entry.key}><td>{entry.key}</td><td>{displayValue(entry.value)}</td></tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : <p>This lookup table has no entries.</p>}
                </div>
              )}
            </article>
          ))}
        </div>
      ) : (
        <section className="app-empty lookup-empty">
          <h2>No lookup tables yet</h2>
          <p>Create a table, then import a two-column CSV to use workspace-owned values in mapping transforms.</p>
        </section>
      )}
    </section>
  );
}
