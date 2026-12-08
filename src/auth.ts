import NextAuth, { type NextAuthConfig } from "next-auth";
import Google from "next-auth/providers/google";
import MicrosoftEntraID from "next-auth/providers/microsoft-entra-id";
import Nodemailer from "next-auth/providers/nodemailer";
import { DrizzleAdapter } from "@auth/drizzle-adapter";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { env } from "./env";
import { getDatabase, withTenant } from "./db";
import {
  accounts,
  memberships,
  sessions,
  tenants,
  users,
  verificationTokens,
} from "./db/schema";

type MembershipInfo = { tenantId: string; role: string };
const tenantRoleSchema = z.enum(["owner", "admin", "reviewer", "uploader", "viewer"]);

async function ensureDefaultMembership(userId: string, email: string): Promise<MembershipInfo> {
  const db = getDatabase();
  const [user] = await db.select({ defaultTenantId: users.defaultTenantId })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (user?.defaultTenantId) {
    const [existing] = await withTenant(user.defaultTenantId, (tx) =>
      tx.select({ tenantId: memberships.tenantId, role: memberships.role })
        .from(memberships)
        .where(eq(memberships.userId, userId))
        .limit(1),
    );
    if (existing) return existing;
  }

  const tenantId = crypto.randomUUID();
  const slug = `workspace-${crypto.randomUUID().replaceAll("-", "")}`;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
    await tx.insert(tenants).values({ id: tenantId, name: `${email.split("@")[0] ?? "Personal"} workspace`, slug });
    await tx.insert(memberships).values({ tenantId, userId, role: "owner" });
    await tx.update(users).set({ defaultTenantId: tenantId }).where(eq(users.id, userId));
  });
  return { tenantId, role: "owner" };
}

const authProviders: NonNullable<NextAuthConfig["providers"]> = [];

if (env.SMTP_HOST && env.SMTP_FROM) {
  const emailProvider = Nodemailer({
    server: {
      host: env.SMTP_HOST,
      port: env.SMTP_PORT ?? 1025,
      secure: (env.SMTP_PORT ?? 1025) === 465,
      ...(env.SMTP_USER && env.SMTP_PASSWORD
        ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } }
        : {}),
    },
    from: env.SMTP_FROM,
  });
  // Auth.js defaults to empty SMTP credentials; clear them for unauthenticated MailHog.
  if (!env.SMTP_USER && !env.SMTP_PASSWORD && typeof emailProvider.server === "object" && emailProvider.server !== null) {
    Object.assign(emailProvider.server, { auth: null });
  }
  authProviders.push(emailProvider);
}

if (env.AUTH_GOOGLE_ID && env.AUTH_GOOGLE_SECRET) {
  authProviders.push(Google({ clientId: env.AUTH_GOOGLE_ID, clientSecret: env.AUTH_GOOGLE_SECRET }));
}

if (env.AUTH_MICROSOFT_ID && env.AUTH_MICROSOFT_SECRET) {
  authProviders.push(MicrosoftEntraID({
    clientId: env.AUTH_MICROSOFT_ID,
    clientSecret: env.AUTH_MICROSOFT_SECRET,
    issuer: `https://login.microsoftonline.com/${env.AUTH_MICROSOFT_TENANT_ID ?? "common"}/v2.0`,
  }));
}

const adapter = env.DATABASE_URL
  ? DrizzleAdapter(getDatabase(), {
      usersTable: users,
      accountsTable: accounts,
      sessionsTable: sessions,
      verificationTokensTable: verificationTokens,
    })
  : undefined;

export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter,
  providers: authProviders,
  secret: env.AUTH_SECRET,
  trustHost: true,
  session: { strategy: "jwt" },
  pages: { signIn: "/sign-in" },
  callbacks: {
    async jwt({ token, user }) {
      if (user?.id && user.email) {
        const membership = await ensureDefaultMembership(user.id, user.email);
        token.activeTenantId = membership.tenantId;
        token.activeRole = tenantRoleSchema.parse(membership.role);
      }
      return token;
    },
    session({ session, token }) {
      const activeTenantId = typeof token.activeTenantId === "string" ? token.activeTenantId : undefined;
      const activeRole = tenantRoleSchema.safeParse(token.activeRole);
      if (session.user && token.sub && activeTenantId && activeRole.success) {
        session.user.id = token.sub;
        session.activeTenantId = activeTenantId;
        session.activeRole = activeRole.data;
      }
      return session;
    },
  },
});
