import type { DefaultSession } from "next-auth";

declare module "next-auth" {
  interface Session {
    user: DefaultSession["user"] & { id: string };
    activeTenantId?: string;
    activeRole?: "owner" | "admin" | "reviewer" | "uploader" | "viewer";
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    activeTenantId?: string;
    activeRole?: "owner" | "admin" | "reviewer" | "uploader" | "viewer";
  }
}
