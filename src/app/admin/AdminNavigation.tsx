import Link from "next/link";

const sections = [
  ["dashboard", "Dashboard"],
  ["clamps", "Clamps"],
  ["vehicles", "Vehicles"],
  ["payments", "Payments"],
  ["alerts", "Tamper alerts"],
  ["release", "Clamp release"],
  ["activity", "Activity logs"],
  ["inventory", "Clamp inventory"],
  ["fine-types", "Fine types"],
  ["staff", "Staff"],
  ["settings", "Settings"],
] as const;

/** Listed only for ADMIN; each page also refuses non-ADMIN users. */
export const ADMIN_ONLY_SECTIONS: ReadonlySet<string> = new Set(["inventory", "fine-types", "staff"]);

export default function AdminNavigation({ active, isAdmin = false }: { active: string; isAdmin?: boolean }) {
  return (
    <nav className="admin-nav" aria-label="Admin sections">
      {sections.filter(([key]) => isAdmin || !ADMIN_ONLY_SECTIONS.has(key)).map(([key, label]) => (
        <Link key={key} href={key === "dashboard" ? "/admin/dashboard" : `/admin/${key}`} aria-current={active === key ? "page" : undefined}>
          {label}
        </Link>
      ))}
    </nav>
  );
}
