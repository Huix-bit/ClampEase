import Link from "next/link";

type Tab = { key: string; label: string; href: string; adminOnly?: boolean };

/** Six top-level tabs; OFFICER sees five (no Management). */
const TOP_TABS: Tab[] = [
  { key: "dashboard", label: "Dashboard", href: "/admin/dashboard" },
  { key: "clamps", label: "Clamps", href: "/admin/clamps" },
  { key: "payments", label: "Payments", href: "/admin/payments" },
  { key: "alerts", label: "Alerts", href: "/admin/alerts" },
  { key: "management", label: "Management", href: "/admin/management/staff", adminOnly: true },
  { key: "settings", label: "Settings", href: "/admin/settings" },
];

/** Sub-tabs per group. Inventory and every Management tab are ADMIN only. */
const SUB_TABS: Record<string, Tab[]> = {
  clamps: [
    { key: "clamps", label: "Active", href: "/admin/clamps" },
    { key: "release", label: "Release", href: "/admin/clamps/release" },
    { key: "inventory", label: "Inventory", href: "/admin/clamps/inventory", adminOnly: true },
  ],
  management: [
    { key: "staff", label: "Staff", href: "/admin/management/staff", adminOnly: true },
    { key: "fine-types", label: "Fine types", href: "/admin/management/fine-types", adminOnly: true },
    { key: "activity", label: "Activity logs", href: "/admin/management/activity", adminOnly: true },
  ],
};

/** Section keys whose pages 404 for non-ADMIN staff. */
export const ADMIN_ONLY_SECTIONS: ReadonlySet<string> = new Set(["inventory", "fine-types", "staff", "activity", "management"]);

/** Maps any page key (including detail-page keys) to its top-level tab. */
function groupOf(active: string) {
  if (["clamps", "vehicles", "release", "inventory"].includes(active)) return "clamps";
  if (["staff", "fine-types", "activity", "management"].includes(active)) return "management";
  return active;
}

/** Canonical URL of a list section. */
export function sectionPath(section: string) {
  for (const tabs of Object.values(SUB_TABS)) {
    const tab = tabs.find((item) => item.key === section);
    if (tab) return tab.href;
  }
  return `/admin/${section}`;
}

function visible(tabs: Tab[], isAdmin: boolean) {
  return tabs.filter((tab) => isAdmin || !tab.adminOnly);
}

export default function AdminNavigation({ active, isAdmin = false }: { active: string; isAdmin?: boolean }) {
  const group = groupOf(active);
  return (
    <nav className="admin-nav" aria-label="Admin sections">
      {visible(TOP_TABS, isAdmin).map((tab) => (
        <Link key={tab.key} href={tab.href} aria-current={group === tab.key ? "page" : undefined}>{tab.label}</Link>
      ))}
    </nav>
  );
}

/** Second row of tabs for the Clamps and Management groups; renders nothing elsewhere. */
export function AdminSubNavigation({ active, isAdmin = false }: { active: string; isAdmin?: boolean }) {
  const tabs = visible(SUB_TABS[groupOf(active)] ?? [], isAdmin);
  if (tabs.length < 2) return null;
  return (
    <nav className="admin-subnav" aria-label="Section tabs">
      {tabs.map((tab) => (
        <Link key={tab.key} href={tab.href} aria-current={active === tab.key ? "page" : undefined}>{tab.label}</Link>
      ))}
    </nav>
  );
}
