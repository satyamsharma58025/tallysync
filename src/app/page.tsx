"use client";

import { useState } from "react";
import {
  ArrowRight, Bot, Check, ChevronRight, CloudUpload, Database,
  FileCheck2, Menu, Play, ReceiptText, ShieldCheck, Sparkles,
  Upload, X, Zap,
} from "lucide-react";
import { APP_CONFIG } from "@/theme";

const workflowData = {
  Manufacturers: { stat: "48 hrs / month saved", items: ["Import purchase and freight bills", "Map HSN and GST ledgers", "Post verified vouchers to Tally"] },
  Traders: { stat: "93% first-pass accuracy", items: ["Batch-upload vendor invoices", "Review GST mismatches in place", "Sync parties and ledgers"] },
  CAs: { stat: "One login, many clients", items: ["Switch client companies securely", "Route entries for reviewer approval", "Track every posting and exception"] },
  "Logistics/CFS": { stat: "BE and batch references retained", items: ["Capture port and shipment references", "Learn freight ledger mappings", "Post service bills with narration"] },
};

const pillars = [
  { icon: Bot, title: "AI parsing", text: "Extract invoice fields, GST splits and references with source-level confidence." },
  { icon: Database, title: "Direct Tally posting", text: "A secure local bridge posts vouchers from the cloud to your own TallyPrime." },
  { icon: ShieldCheck, title: "GST-correct by design", text: "Check ledgers, taxes, balance and party state before anything is posted." },
  { icon: FileCheck2, title: "Audit trail", text: "Every approval, XML action and Tally response stays linked to a clear history." },
];

const labCards = [
  { icon: Upload, title: "Invoice Parser", tag: "PDF + image", lines: ["Invoice", "Vendor", "GST split"] },
  { icon: ReceiptText, title: "Voucher Mapper", tag: "Learnable", lines: ['CFS CHARGES-40"', "18% INPUT IGST"] },
  { icon: Check, title: "Tally Pre-flight", tag: "Before posting", lines: ["Ledger check", "Balance check", "Duplicate check"] },
  { icon: Zap, title: "Exception Fixer", tag: "Plain language", lines: ["Create missing ledger", "Remap voucher type"] },
];

const steps = [
  ["01", "Upload", "Drop a purchase, expense or GST invoice, or send it to your tenant inbox."],
  ["02", "Parse", "TallySync extracts parties, lines, tax, references and source confidence."],
  ["03", "Review", "Accountants verify highlighted fields and resolve mismatches side by side."],
  ["04", "Map", "The ledger engine selects the party, expense, tax and voucher masters."],
  ["05", "Pre-flight", "Balance, duplicates and the live Tally company are checked before posting."],
  ["06", "Post", "The bridge sends calibrated XML and records the exact Tally response."],
];

export default function Home() {
  const [activeWorkflow, setActiveWorkflow] = useState<keyof typeof workflowData>("Manufacturers");
  const [menuOpen, setMenuOpen] = useState(false);
  const workflow = workflowData[activeWorkflow];

  return (
    <main>
      <header className="nav-shell">
        <nav className="container nav" aria-label="Primary navigation">
          <a className="brand" href="#" aria-label={`${APP_CONFIG.name} home`}>
            <span className="brand-mark"><ArrowRight size={17} strokeWidth={3} /></span>{APP_CONFIG.name}
          </a>
          <div className={`nav-links ${menuOpen ? "open" : ""}`}>
            <a href="#why" onClick={() => setMenuOpen(false)}>Why TallySync</a>
            <a href="#how" onClick={() => setMenuOpen(false)}>How it works</a>
            <a href="#features" onClick={() => setMenuOpen(false)}>Features</a>
            <a href="#stories" onClick={() => setMenuOpen(false)}>Stories</a>
            <a href="#pricing" onClick={() => setMenuOpen(false)}>Pricing</a>
          </div>
          <div className="nav-actions">
            <a className="text-link" href="#callback">Request a callback</a>
            <a className="button button-small" href="#start">Start free</a>
            <button className="menu-button" type="button" aria-label="Toggle menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
              {menuOpen ? <X /> : <Menu />}
            </button>
          </div>
        </nav>
      </header>

      <section className="hero" id="start">
        <div className="container hero-grid">
          <div className="hero-copy reveal">
            <p className="eyebrow">THE MARKET HAS CHANGED</p>
            <h1>Post every invoice to Tally <em>without retyping.</em></h1>
            <p className="hero-lede">TallySync reads GST invoices, learns your voucher mappings, and posts to each client&apos;s TallyPrime through a secure local bridge.</p>
            <div className="hero-actions">
              <a className="button" href="#pricing">Start with 25 free pages <ArrowRight size={18} /></a>
              <a className="button button-secondary" href="#how"><Play size={17} fill="currentColor" /> See how it works</a>
            </div>
            <div className="trust-row"><span><Check size={15} /> No card required</span><span><Check size={15} /> Setup in minutes</span></div>
          </div>
          <div className="demo-card reveal" aria-label="Invoice review demonstration">
            <div className="demo-top"><div><span className="status-dot" /> <strong>Invoice review</strong></div><span className="demo-badge">96% confidence</span></div>
            <div className="demo-body">
              <div className="pdf-preview"><div className="pdf-toolbar"><span /><span /><span /></div><div className="invoice-sheet">
                <div className="invoice-brand">CENTURY <b>INFRA</b></div><div className="invoice-line" />
                <div className="invoice-meta"><span>INVOICE</span><b>2605114495</b></div>
                <div className="highlight">CENTURY INFRA LIMITED</div><div className="highlight gst-highlight">GSTIN 19AAKCC0058R1Z2</div>
                <div className="invoice-table">{[68,82,72,88,76].map((width,index) => <div key={index}><span style={{ width }} /><b>{index === 4 ? "₹24,851.00" : ""}</b></div>)}</div>
              </div></div>
              <div className="review-panel">
                <span className="field-label">SUPPLIER</span><strong>CENTURY INFRA LIMITED</strong>
                <div className="confidence"><span className="green" /> GSTIN verified</div>
                <span className="field-label">PLACE OF SUPPLY</span><strong>Jharkhand</strong>
                <div className="confidence"><span className="green" /> IGST selected</div>
                <div className="warning-box"><strong>₹4,473.18</strong><span>Printed tax reconcile check</span></div>
                <button type="button">Approve &amp; Post <ArrowRight size={15} /></button>
              </div>
            </div>
          </div>
        </div>
        <a className="container guide-banner" href="#how"><span><Sparkles size={18} /> New guide</span><strong>GST automation for Indian accounting teams</strong><ChevronRight size={18} /></a>
      </section>

      <section className="section" id="why">
        <div className="container"><p className="eyebrow centered">WHY TALLYSYNC</p><h2 className="section-title">Built different. Designed for the real work.</h2>
          <div className="pillar-grid">{pillars.map(({ icon: Icon, title, text }) => <article className="pillar-card" key={title}><span className="icon-box"><Icon size={22} /></span><h3>{title}</h3><p>{text}</p></article>)}</div>
        </div>
      </section>

      <div className="marquee" aria-label="Supported platforms"><div className="marquee-track">{["TallyPrime","Tally.ERP 9","GST portal","WhatsApp","Gmail","S3 Storage","TallyPrime","Tally.ERP 9","GST portal","WhatsApp","Gmail","S3 Storage"].map((item,i) => <span key={`${item}-${i}`}>{item}</span>)}</div></div>

      <section className="section workflow-section" id="features"><div className="container">
        <p className="eyebrow">FIND YOUR WORKFLOW</p><h2 className="section-title left">One operating system for every invoice.</h2>
        <div className="workflow-tabs" role="tablist" aria-label="Workflows">{(Object.keys(workflowData) as Array<keyof typeof workflowData>).map((name) => <button key={name} type="button" role="tab" aria-selected={activeWorkflow === name} className={activeWorkflow === name ? "active" : ""} onClick={() => setActiveWorkflow(name)}>{name}</button>)}</div>
        <div className="workflow-card"><div className="workflow-visual"><div className="workflow-metric"><strong>{workflow.stat.split(" ")[0]}</strong><span>{workflow.stat.split(" ").slice(1).join(" ")}</span></div><div className="flow-lines"><span /><span /><span /></div></div>
          <div className="workflow-copy"><p className="eyebrow">WHAT YOU GET</p><ol>{workflow.items.map((item,i) => <li key={item}><b>0{i+1}</b><span>{item}</span></li>)}</ol><div className="workflow-actions"><a href="#how">Go to guide <ArrowRight size={16} /></a><button type="button">Download brochure</button></div></div>
        </div>
      </div></section>

      <section className="section lab-section"><div className="container"><p className="eyebrow centered">PRACTICE THE REAL WORK</p><h2 className="section-title">Purpose-built tools, not another inbox.</h2>
        <div className="lab-grid">{labCards.map(({icon:Icon,title,tag,lines}) => <article className="lab-card" key={title}><div className="lab-screen"><div className="lab-screen-top"><Icon size={18} /><span>{tag}</span></div>{lines.map(line => <div className="lab-line" key={line}><Check size={14} /> {line}</div>)}</div><div className="lab-footer"><h3>{title}</h3><ArrowRight size={18} /></div></article>)}</div>
      </div></section>

      <section className="section" id="stories"><div className="container"><p className="eyebrow centered">CUSTOMER STORIES</p><h2 className="section-title">Less retyping. More accounting judgment.</h2>
        <div className="story-grid"><article className="story-card"><p>BEFORE</p><strong>6 hrs/week</strong><span>manual invoice entry</span><div><b>NOW</b><strong>20 min</strong><span>review and posting</span></div></article><article className="story-card accent-story"><p>PLANNED</p><strong>Customer metric</strong><span>to be verified</span><div><b>SAMPLE</b><strong>Real stories soon</strong><span>Replace with approved data</span></div></article></div>
      </div></section>

      <section className="section how-section" id="how"><div className="container"><p className="eyebrow centered">HOW IT WORKS</p><h2 className="section-title">From PDF to posted voucher.</h2>
        <div className="steps">{steps.map(([number,title,text]) => <article className="step" key={number}><div className="step-number">{number}</div><div className="step-content"><h3>{title}</h3><p>{text}</p></div><div className="step-visual"><div className="visual-bar" /><div className="visual-card"><span /><b /><span /></div></div></article>)}</div>
      </div></section>

      <section className="proof-band"><div className="container proof-grid">{[["SAMPLE","Processing accuracy"],["SAMPLE","Hours saved"],["SAMPLE","Vouchers posted"],["SAMPLE","Error-free post rate"]].map(([value,label]) => <div key={label}><strong>{value}</strong><span>{label}</span></div>)}</div></section>

      <section className="section resources" id="pricing"><div className="container"><p className="eyebrow centered">RESOURCES</p><h2 className="section-title">Start with a clearer way to work.</h2>
        <div className="resource-grid"><article><span>GUIDE</span><h3>GST invoice posting checklist</h3><a href="#start">Read guide <ArrowRight size={15} /></a></article><article><span>WORKFLOW</span><h3>Configure your first bridge</h3><a href="#start">View setup <ArrowRight size={15} /></a></article><article><span>PLAYBOOK</span><h3>Clean ledgers before go-live</h3><a href="#start">Get checklist <ArrowRight size={15} /></a></article></div>
      </div></section>

      <section className="final-cta" id="callback"><div className="container final-inner"><div><p className="eyebrow">GET STARTED</p><h2>Make the next invoice your easiest one.</h2></div><div><a className="button button-white" href="#start">Start free <ArrowRight size={18} /></a><a className="callback-link" href="mailto:hello@tallysync.local">Request a callback</a></div></div></section>
      <footer><div className="container footer-grid"><div><a className="brand footer-brand" href="#"><span className="brand-mark"><ArrowRight size={17} strokeWidth={3} /></span>{APP_CONFIG.name}</a><p>Invoice automation for Tally, built for Indian accounting teams.</p></div><div><strong>Product</strong><a href="#features">Features</a><a href="#how">How it works</a><a href="#pricing">Pricing</a></div><div><strong>Company</strong><a href="#stories">Stories</a><a href="#start">Contact</a><a href="#start">Security</a></div><div><strong>Legal</strong><a href="#start">Privacy</a><a href="#start">Terms</a><a href="#start">Data retention</a></div></div><div className="container footer-bottom"><span>© 2026 TallySync</span><span>India</span></div></footer>
      <a className="whatsapp" href="https://wa.me/" aria-label="Chat on WhatsApp"><CloudUpload size={20} /></a>
    </main>
  );
}
