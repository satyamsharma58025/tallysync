import type { Metadata } from "next";
import "./globals.css";
import { APP_CONFIG } from "@/theme";

export const metadata: Metadata = {
  title: `${APP_CONFIG.name} - Document automation`,
  description: "Upload a document, get structured data, and deliver it to the tools you use.",
  openGraph: {
    title: `${APP_CONFIG.name} - Document automation`,
    description: "Ingest, extract, review, transform and deliver business documents.",
  },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
