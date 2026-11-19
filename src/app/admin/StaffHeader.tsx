import Link from "next/link";
import { LogOut, ShieldCheck } from "lucide-react";
import { logoutAction } from "@/lib/actions/auth";

/** The one header for every staff page: same logo, name, role badge and sign-out for ADMIN and OFFICER. */
export default function StaffHeader({ officer }: { officer: { fullName: string; role: string } }) {
  return (
    <header className="admin-header">
      <Link className="brand" href="/admin/dashboard"><span className="brand-mark"><ShieldCheck size={19} /></span>ClampEase</Link>
      <div className="admin-user">
        <span>{officer.fullName}</span>
        <span className="admin-role">{officer.role}</span>
        <form action={logoutAction}><button type="submit" aria-label="Sign out"><LogOut size={17} /> <span>Sign out</span></button></form>
      </div>
    </header>
  );
}
