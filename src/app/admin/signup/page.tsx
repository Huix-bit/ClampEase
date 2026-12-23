import Link from "next/link";
import { redirect } from "next/navigation";
import { UserPlus } from "lucide-react";
import BrandLogo from "@/app/BrandLogo";
import { MIN_PASSWORD_LENGTH } from "@/lib/password-policy";
import { isSupabaseAuthConfigured } from "@/lib/supabase/config";
import { ADMIN_LOGIN_PATH } from "@/lib/supabase/staff-access";
import SignUpForm from "./SignUpForm";

export const dynamic = "force-dynamic";

export default function AdminSignUpPage() {
  // Local demo mode has no Supabase Auth to register with.
  if (!isSupabaseAuthConfigured()) redirect(ADMIN_LOGIN_PATH);

  return (
    <main className="login-page">
      <header className="driver-header">
        <Link className="brand" href="/" aria-label="ClampEase home"><BrandLogo priority /></Link>
        <span>Officer access</span>
      </header>
      <section className="login-content">
        <span className="panel-icon"><UserPlus size={20} /></span>
        <p className="eyebrow">Officer portal</p>
        <h1>Create a staff account</h1>
        <p className="login-copy">
          Use your work email and a password of at least {MIN_PASSWORD_LENGTH} characters. After you confirm your email,
          an administrator must approve your account before you can sign in.
        </p>
        <SignUpForm />
        <Link className="back-link" href={ADMIN_LOGIN_PATH}>Already have an account? Sign in</Link>
      </section>
    </main>
  );
}
