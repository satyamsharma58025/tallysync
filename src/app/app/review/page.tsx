import Link from "next/link";
import { desc, eq } from "drizzle-orm";
import { Archive } from "lucide-react";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { documents, extractionRuns, templates } from "@/db/schema";

const reviewRoles = ["owner", "admin", "reviewer"] as const;

export const instant = false;

export default async function ReviewQueuePage() {
  let actor;
  try {
    actor = await requireRole(...reviewRoles);
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return <main className="app-content"><p role="alert">{error.message}</p></main>;
    }
    throw error;
  }

  const runs = await withTenant(actor.tenantId, (tx) =>
    tx.select({
      id: extractionRuns.id,
      name: documents.name,
      createdAt: extractionRuns.createdAt,
      templateKey: templates.key,
    }).from(extractionRuns)
      .innerJoin(documents, eq(documents.id, extractionRuns.documentId))
      .innerJoin(templates, eq(templates.id, extractionRuns.templateId))
      .where(eq(extractionRuns.status, "needs_review"))
      .orderBy(desc(extractionRuns.createdAt)),
  );

  return (
    <main className="app-content">
      <div className="app-heading">
        <div><p>PRIMARY WORKSPACE</p><h1>Review queue</h1></div>
      </div>
      {runs.length === 0
        ? <section className="app-empty">
          <span className="empty-icon"><Archive size={26} /></span>
          <h2>No documents need review</h2>
          <p>Low-confidence or invalid extraction results will appear here.</p>
        </section>
        : <section className="document-list" aria-label="Documents to review">
          <ul>{runs.map((run) => (
            <li key={run.id}>
              <div>
                <strong>{run.name}</strong>
                <span>{run.templateKey} · {run.createdAt.toLocaleString()}</span>
              </div>
              <span className="document-status">needs review</span>
              <Link href={`/app/review/${run.id}`}>Open review</Link>
            </li>
          ))}</ul>
        </section>}
    </main>
  );
}
