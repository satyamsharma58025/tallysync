import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { CustomTemplateBuilder } from "./template-builder";

export const instant = false;

export default async function NewTemplatePage() {
  try {
    await requireRole("owner", "admin");
  } catch (error) {
    if (error instanceof AuthorizationError) {
      if (error.status === 401) redirect("/sign-in");
      redirect("/app/templates");
    }
    throw error;
  }

  return (
    <main className="app-content">
      <div className="app-heading">
        <div><p>PRIVATE WORKSPACE TEMPLATE</p><h1>Create a template</h1></div>
        <Link className="filter-reset" href="/app/templates">Back to gallery</Link>
      </div>
      <CustomTemplateBuilder />
    </main>
  );
}
