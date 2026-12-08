import type { Metadata } from "next";
import "./globals.css";
import { APP_CONFIG } from "@/theme";

export const metadata: Metadata = {
  title: `${APP_CONFIG.name} - Invoice automation for Tally`,
  description:
    "Upload, parse, review, and post GST invoices to TallyPrime without retyping.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
