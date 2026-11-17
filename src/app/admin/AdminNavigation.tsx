import Link from "next/link";

const sections = [
  ["dashboard", "Dashboard"],
  ["clamps", "Clamps"],
  ["vehicles", "Vehicles"],
  ["payments", "Payments"],
  ["alerts", "Tamper alerts"],
  ["release", "Clamp release"],
  ["activity", "Activity logs"],
  ["staff", "Staff"],
  ["settings", "Settings"],
] as const;

/** The Staff section is listed only for ADMIN; the page itself also refuses non-ADMIN users. */
export default function AdminNavigation({ active, isAdmin = false }: { active: string; isAdmin?: boolean }) {
  return (
    <nav className="admin-nav" aria-label="Admin sections">
      {sections.filter(([key]) => key !== "staff" || isAdmin).map(([key, label]) => (
        <Link key={key} href={key === "dashboard" ? "/admin/dashboard" : `/admin/${key}`} aria-current={active === key ? "page" : undefined}>
          {label}
        </Link>
      ))}
    </nav>
  );
}
