import { AcceptInviteForm } from "./invite-form";

export const instant = false;

export default async function InvitePage({
  searchParams,
}: {
  searchParams: Promise<{ tenantId?: string; token?: string }>;
}) {
  const { tenantId, token } = await searchParams;
  return (
    <main className="auth-page">
      <section className="auth-card">
        <h1>Join a workspace</h1>
        <p>Sign in with the email address that received this invitation, then accept it.</p>
        {tenantId && token
          ? <AcceptInviteForm tenantId={tenantId} token={token} />
          : <p className="auth-notice">This invitation link is incomplete.</p>}
      </section>
    </main>
  );
}
