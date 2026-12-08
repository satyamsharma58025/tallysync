import "server-only";
import { auth } from "../auth";

export type TenantRole = "owner" | "admin" | "reviewer" | "uploader" | "viewer";

export class AuthorizationError extends Error {
  constructor(public readonly status: 401 | 403, message: string) {
    super(message);
    this.name = "AuthorizationError";
  }
}

export async function requireRole(...allowedRoles: TenantRole[]) {
  const session = await auth();
  if (!session?.user?.id || !session.activeTenantId || !session.activeRole) {
    throw new AuthorizationError(401, "Sign in is required.");
  }
  if (!allowedRoles.includes(session.activeRole)) {
    throw new AuthorizationError(403, "You do not have permission to perform this action.");
  }
  return {
    userId: session.user.id,
    tenantId: session.activeTenantId,
    role: session.activeRole,
  };
}
