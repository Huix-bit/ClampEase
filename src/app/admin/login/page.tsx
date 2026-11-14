import Link from "next/link";
import { LockKeyhole, ShieldCheck } from "lucide-react";
import { safeAdminNext, STAFF_DENIED_PARAM } from "@/lib/supabase/staff-access";
import LoginForm from "./LoginForm";

export default async function AdminLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; [STAFF_DENIED_PARAM]?: string }>;
}) {
  const { next, denied } = await searchParams;
  const nextPath = safeAdminNext(next);
  const showDeniedNotice = denied === "staff";

  return (
    <main className="login-page">
      <header className="driver-header">
        <Link className="brand" href="/"><span className="brand-mark"><ShieldCheck size={19} /></span>ClampEase</Link>
        <span>Officer access</span>
      </header>
      <section className="login-content">
        <span className="panel-icon"><LockKeyhole size={20} /></span>
        <p className="eyebrow">Officer portal</p>
        <h1>Sign in</h1>
        <p className="login-copy">Use your authorised ClampEase account to access operational records.</p>
        {showDeniedNotice && (
          <p className="form-error" role="status">
            That account is not authorised for the officer portal. Sign in with a provisioned staff account.
          </p>
        )}
        <LoginForm nextPath={nextPath} />
        <Link className="back-link" href="/">Back to ClampEase</Link>
      </section>
    </main>
  );
}
