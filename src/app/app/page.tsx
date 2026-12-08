import Link from "next/link";
import { ArrowRight, Upload } from "lucide-react";

export default function AppHome() {
  return (
    <main className="app-content">
      <div className="app-heading"><div><p>PRIMARY WORKSPACE</p><h1>Inbox</h1></div><button type="button" className="app-primary"><Upload size={17} /> Upload document</button></div>
      <section className="pipeline-grid" aria-label="Document pipeline">
        {[["Uploaded", "0"], ["Processing", "0"], ["Needs review", "0"], ["Delivered", "0"]].map(([name,count]) => (
          <article key={name}><span>{name}</span><strong>{count}</strong></article>
        ))}
      </section>
      <section className="app-empty"><span className="empty-icon"><Upload size={26} /></span><h2>No documents yet</h2><p>Upload a PDF, image or spreadsheet to begin the extraction workflow.</p><button type="button" className="app-primary">Upload first document <ArrowRight size={17} /></button></section>
      <nav className="app-links" aria-label="Workspace quick links">
        <Link href="/app/templates">Create or choose a template</Link>
        <Link href="/app/workflows">Configure a workflow</Link>
      </nav>
    </main>
  );
}
