"use client";

import { useState } from "react";
import Link from "next/link";
import {
  ArrowRight, Bot, Check, FileCheck2, Menu, ShieldCheck,
  Sparkles, TableProperties, Upload, Workflow, X,
} from "lucide-react";
import { APP_CONFIG } from "@/theme";

const functions = {
  Finance: ["Invoices", "Statements", "Purchase orders", "Expense receipts"],
  "Operations & Logistics": ["Shipping records", "Packing lists", "Delivery notes", "Work orders"],
  "HR": ["Resumes", "Timesheets", "Onboarding packs", "Leave forms"],
  "Legal & Compliance": ["Contracts", "Licences", "Forms", "Policies"],
  "Insurance & Lending": ["Applications", "Claims", "Policy schedules", "Support documents"],
  "Healthcare": ["Referrals", "Lab reports", "Intake forms", "Prior authorizations"],
  "Public sector": ["Tenders", "Citizen forms", "Grant applications", "Certificates"],
};

const pillars = [
  { icon: Bot, title: "Extraction", text: "Convert files and scans into validated, structured fields." },
  { icon: ShieldCheck, title: "Validation", text: "Apply rules, cross-check totals and route uncertain fields to review." },
  { icon: FileCheck2, title: "Human review", text: "Resolve low-confidence fields with a focused split-view workspace." },
  { icon: Workflow, title: "Automated delivery", text: "Send approved results to every destination through connectors." },
];

const labCards = [
  { icon: Upload, title: "Ingest", tag: "Any format", lines: ["PDF or image", "Bulk upload", "Email or API"] },
  { icon: TableProperties, title: "Extract", tag: "Schema first", lines: ["Structured fields", "Confidence", "Source location"] },
  { icon: Check, title: "Review", tag: "Human in the loop", lines: ["Inline checks", "Approvals", "Corrections"] },
  { icon: Workflow, title: "Deliver", tag: "Any destination", lines: ["Download", "Webhook", "Connector"] },
];

export default function Home() {
  const [activeFunction, setActiveFunction] = useState<keyof typeof functions>("Finance");
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <main>
      <header className="nav-shell">
        <nav className="container nav" aria-label="Primary navigation">
          <a className="brand" href="#" aria-label={`${APP_CONFIG.name} home`}>
            <span className="brand-mark"><ArrowRight size={17} strokeWidth={3} /></span>{APP_CONFIG.name}
          </a>
          <div className={`nav-links ${menuOpen ? "open" : ""}`}>
            <a href="#why" onClick={() => setMenuOpen(false)}>Why {APP_CONFIG.name}</a>
            <a href="#how" onClick={() => setMenuOpen(false)}>How it works</a>
            <a href="#templates" onClick={() => setMenuOpen(false)}>Templates</a>
            <a href="#integrations" onClick={() => setMenuOpen(false)}>Integrations</a>
            <a href="#pricing" onClick={() => setMenuOpen(false)}>Pricing</a>
          </div>
          <div className="nav-actions">
            <a className="text-link" href="/sign-in">Sign in</a>
            <Link className="button button-small" href="/app">Open workspace</Link>
            <button className="menu-button" type="button" aria-label="Toggle menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
              {menuOpen ? <X /> : <Menu />}
            </button>
          </div>
        </nav>
      </header>

      <section className="hero" id="start">
        <div className="container hero-grid">
          <div className="hero-copy reveal">
            <p className="eyebrow">DOCUMENT AUTOMATION</p>
            <h1>Turn any document into <em>automated work.</em></h1>
            <p className="hero-lede">Upload a document, get structured data, then deliver it to the tools and systems your team already uses.</p>
            <div className="hero-actions">
              <Link className="button" href="/app">Start processing <ArrowRight size={18} /></Link>
              <a className="button button-secondary" href="#how">See the workflow</a>
            </div>
            <div className="trust-row"><span><Check size={15} /> No setup fee</span><span><Check size={15} /> Tenant isolated</span></div>
          </div>
          <div className="demo-card reveal" aria-label="Document extraction demonstration">
            <div className="demo-top"><div><span className="status-dot" /> <strong>Extraction review</strong></div><span className="demo-badge">Confidence aware</span></div>
            <div className="demo-body">
              <div className="pdf-preview"><div className="pdf-toolbar"><span /><span /><span /></div><div className="invoice-sheet">
                <div className="invoice-brand">Source <b>document</b></div><div className="invoice-line" />
                <div className="invoice-meta"><span>FIELD GROUP</span><b>Document data</b></div>
                <div className="highlight">Primary entity</div><div className="highlight gst-highlight">Reference identifier</div>
                <div className="invoice-table">{[68,82,72,88,76].map((width,index) => <div key={index}><span style={{ width }} /><b>{index === 4 ? "Validated" : ""}</b></div>)}</div>
              </div></div>
              <div className="review-panel">
                <span className="field-label">EXTRACTED FIELD</span><strong>Entity name</strong>
                <div className="confidence"><span className="green" /> 96% confidence</div>
                <span className="field-label">VALIDATION</span><strong>Rules passed</strong>
                <div className="warning-box"><strong>Review queued</strong><span>Low-confidence field found</span></div>
                <button type="button">Approve &amp; Deliver <ArrowRight size={15} /></button>
              </div>
            </div>
          </div>
        </div>
        <a className="container guide-banner" href="#how"><span><Sparkles size={18} /> Product guide</span><strong>From document ingestion to delivery</strong><ArrowRight size={18} /></a>
      </section>

      <section className="section" id="why">
        <div className="container"><p className="eyebrow centered">WHY {APP_CONFIG.name}</p><h2 className="section-title">One system for every document workflow.</h2>
          <div className="pillar-grid">{pillars.map(({ icon: Icon, title, text }) => <article className="pillar-card" key={title}><span className="icon-box"><Icon size={22} /></span><h3>{title}</h3><p>{text}</p></article>)}</div>
        </div>
      </section>

      <div className="marquee" aria-label="Supported formats"><div className="marquee-track">{["PDF","Images","Spreadsheets","Email","Web API","Scans","PDF","Images","Spreadsheets","Email","Web API","Scans"].map((item,i) => <span key={`${item}-${i}`}>{item}</span>)}</div></div>

      <section className="section workflow-section" id="templates"><div className="container">
        <p className="eyebrow">FIND YOUR WORKFLOW</p><h2 className="section-title left">Choose a function. Start with a template.</h2>
        <div className="workflow-tabs" role="tablist" aria-label="Function workflows">{(Object.keys(functions) as Array<keyof typeof functions>).map((name) => <button key={name} type="button" role="tab" aria-selected={activeFunction === name} className={activeFunction === name ? "active" : ""} onClick={() => setActiveFunction(name)}>{name}</button>)}</div>
        <div className="workflow-card"><div className="workflow-visual"><div className="workflow-metric"><strong>{functions[activeFunction].length}</strong><span>example templates</span></div><div className="flow-lines"><span /><span /><span /></div></div>
          <div className="workflow-copy"><p className="eyebrow">WHAT YOU CAN PROCESS</p><ol>{functions[activeFunction].map((item,i) => <li key={item}><b>0{i+1}</b><span>{item}</span></li>)}</ol><div className="workflow-actions"><Link href="/app">Open workspace <ArrowRight size={16} /></Link><button type="button">Browse templates</button></div></div>
        </div>
      </div></section>

      <section className="section lab-section" id="integrations"><div className="container"><p className="eyebrow centered">CORE WORKFLOW</p><h2 className="section-title">Purpose-built for document-to-action work.</h2>
        <div className="lab-grid">{labCards.map(({icon:Icon,title,tag,lines}) => <article className="lab-card" key={title}><div className="lab-screen"><div className="lab-screen-top"><Icon size={18} /><span>{tag}</span></div>{lines.map(line => <div className="lab-line" key={line}><Check size={14} /> {line}</div>)}</div><div className="lab-footer"><h3>{title}</h3><ArrowRight size={18} /></div></article>)}</div>
      </div></section>

      <section className="proof-band"><div className="container proof-grid">{[["Stage 2","Foundation"],["Schema","First"],["Tenant","Isolated"],["Audit","Ready"]].map(([value,label]) => <div key={label}><strong>{value}</strong><span>{label}</span></div>)}</div></section>

      <section className="section resources" id="pricing"><div className="container"><p className="eyebrow centered">RESOURCES</p><h2 className="section-title">Start with a template and make it yours.</h2>
        <div className="resource-grid"><article><span>GUIDE</span><h3>Authoring a document template</h3><a href="/docs">Read guide <ArrowRight size={15} /></a></article><article><span>CONNECTORS</span><h3>Designing destination delivery</h3><a href="/docs">View SDK <ArrowRight size={15} /></a></article><article><span>SECURITY</span><h3>Tenant isolation and retention</h3><a href="/docs">View controls <ArrowRight size={15} /></a></article></div>
      </div></section>

      <section className="final-cta" id="callback"><div className="container final-inner"><div><p className="eyebrow">GET STARTED</p><h2>Make the next document an automated action.</h2></div><div><Link className="button button-white" href="/app">Open workspace <ArrowRight size={18} /></Link><a className="callback-link" href="/sign-in">Sign in</a></div></div></section>
      <footer><div className="container footer-grid"><div><a className="brand footer-brand" href="#"><span className="brand-mark"><ArrowRight size={17} strokeWidth={3} /></span>{APP_CONFIG.name}</a><p>Universal document-to-action automation.</p></div><div><strong>Product</strong><a href="#templates">Templates</a><a href="#how">How it works</a><a href="#pricing">Pricing</a></div><div><strong>Company</strong><a href="/docs">Security</a><a href="/docs">Contact</a><a href="/docs">Documentation</a></div><div><strong>Legal</strong><a href="/docs">Privacy</a><a href="/docs">Terms</a><a href="/docs">Retention</a></div></div><div className="container footer-bottom"><span>© 2026 {APP_CONFIG.name}</span><span>Universal platform</span></div></footer>
      <Link className="whatsapp" href="/app" aria-label="Open workspace"><Upload size={20} /></Link>
    </main>
  );
}
