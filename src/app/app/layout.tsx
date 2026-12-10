import type { ReactNode } from "react";
import Link from "next/link";
import {
  Archive, Bell, Boxes, CircleGauge, FileStack, ListTree, Send, Settings,
  TableProperties, Workflow, Cable, ScrollText,
} from "lucide-react";
import { APP_CONFIG } from "@/theme";

const navigation = [
  { name: "Inbox", href: "/app", icon: FileStack },
  { name: "Documents", href: "/app/documents", icon: Archive },
  { name: "Review queue", href: "/app/review", icon: TableProperties },
  { name: "Templates", href: "/app/templates", icon: Boxes },
  { name: "Workflows", href: "/app/workflows", icon: Workflow },
  { name: "Integrations", href: "/app/integrations", icon: Cable },
  { name: "Lookup tables", href: "/app/lookups", icon: ListTree },
  { name: "Deliveries", href: "/app/deliveries", icon: Send },
  { name: "Analytics", href: "/app/analytics", icon: CircleGauge },
  { name: "Audit", href: "/app/audit", icon: ScrollText },
  { name: "Settings", href: "/app/settings", icon: Settings },
];

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <div className="app-shell">
      <aside className="app-sidebar">
        <Link className="brand app-brand" href="/app"><span className="brand-mark">D</span>{APP_CONFIG.name}</Link>
        <nav aria-label="Workspace navigation">
          {navigation.map(({ name, href, icon: Icon }) => (
            <Link href={href} key={name}><Icon size={18} /><span>{name}</span></Link>
          ))}
        </nav>
      </aside>
      <div className="app-main">
        <header className="app-topbar">
          <button type="button" className="workspace-switcher">Primary workspace <span>⌄</span></button>
          <div className="topbar-actions"><button type="button" aria-label="Notifications"><Bell size={18} /></button><span className="avatar">DO</span></div>
        </header>
        {children}
      </div>
    </div>
  );
}
