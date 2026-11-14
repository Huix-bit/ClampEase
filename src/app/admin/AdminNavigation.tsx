import Link from "next/link";

const sections = [
  ["dashboard", "Dashboard"],
  ["clamps", "Clamps"],
  ["vehicles", "Vehicles"],
  ["payments", "Payments"],
  ["alerts", "Tamper alerts"],
  ["release", "Clamp release"],
  ["activity", "Activity logs"],
  ["settings", "Settings"],
] as const;

export default function AdminNavigation({ active }: { active: string }) {
  return (
    <nav className="admin-nav" aria-label="Admin sections">
      {sections.map(([key, label]) => (
        <Link key={key} href={key === "dashboard" ? "/admin/dashboard" : `/admin/${key}`} aria-current={active === key ? "page" : undefined}>
          {label}
        </Link>
      ))}
    </nav>
  );
}