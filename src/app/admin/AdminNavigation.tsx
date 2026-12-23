import StaffBreadcrumbs, { type Crumb } from "./StaffBreadcrumbs";
import StaffSidebar, { type NavEntry } from "./StaffSidebar";

/**
 * Staff navigation model: one persistent sidebar per role, built only from routes
 * that already exist. Role access is still enforced by each page (ADMIN-only
 * sections 404 for officers); hiding a link here is presentation only.
 */

const ADMIN_NAV: NavEntry[] = [
  { key: "dashboard", label: "Dashboard", href: "/admin/dashboard" },
  {
    key: "clamp-management", label: "Clamp Management", children: [
      { key: "clamps", label: "Overview", href: "/admin/clamps" },
      { key: "inventory", label: "Inventory", href: "/admin/clamps/inventory" },
      { key: "vehicles", label: "Deployments", href: "/admin/clamps#vehicles" },
      { key: "release", label: "Release", href: "/admin/clamps/release" },
    ],
  },
  { key: "payments", label: "Payments", href: "/admin/payments" },
  { key: "staff", label: "Users", href: "/admin/management/staff" },
  { key: "officers", label: "Officers", href: "/admin/management/staff?role=OFFICER" },
  { key: "fine-types", label: "Fine Types", href: "/admin/management/fine-types" },
  { key: "alerts", label: "Alerts", href: "/admin/alerts" },
  { key: "activity", label: "Activity logs", href: "/admin/management/activity" },
  { key: "settings", label: "Settings", href: "/admin/settings" },
];

const OFFICER_NAV: NavEntry[] = [
  { key: "dashboard", label: "Dashboard", href: "/admin/dashboard" },
  {
    key: "clamp-operations", label: "Clamp Operations", children: [
      // Same label as ADMIN and the page title ("Clamp overview"); "Inventory" is the ADMIN-only list.
      { key: "clamps", label: "Overview", href: "/admin/clamps" },
      { key: "deploy", label: "Deploy Clamp", href: "/admin/clamps/new" },
      { key: "release", label: "Release Clamp", href: "/admin/clamps/release" },
    ],
  },
  { key: "alerts", label: "Alerts", href: "/admin/alerts" },
  { key: "assistance", label: "Assistance Requests", href: "/admin/alerts#assistance" },
  { key: "settings", label: "My account", href: "/admin/settings" },
];

/** Section keys whose pages 404 for non-ADMIN staff. */
export const ADMIN_ONLY_SECTIONS: ReadonlySet<string> = new Set(["inventory", "fine-types", "staff", "activity", "management"]);

/** Canonical URL of each list section (search forms submit here). */
const SECTION_PATHS: Record<string, string> = {
  clamps: "/admin/clamps",
  inventory: "/admin/clamps/inventory",
  release: "/admin/clamps/release",
  staff: "/admin/management/staff",
  "fine-types": "/admin/management/fine-types",
  activity: "/admin/management/activity",
};

export function sectionPath(section: string) {
  return SECTION_PATHS[section] ?? `/admin/${section}`;
}

function navFor(isAdmin: boolean) {
  return isAdmin ? ADMIN_NAV : OFFICER_NAV;
}

/** Page key -> the sidebar item it belongs to (detail pages map to their list). */
function activeItem(active: string, isAdmin: boolean) {
  if (active === "management") return "staff";
  // Officers have no separate Deployments item: vehicle records sit under their clamp list.
  if (active === "vehicles" && !isAdmin) return "clamps";
  return active;
}

/** Persistent left sidebar (top menu button on small screens). */
export default function AdminNavigation({ active, isAdmin = false }: { active: string; isAdmin?: boolean }) {
  return <StaffSidebar entries={navFor(isAdmin)} active={activeItem(active, isAdmin)} roleLabel={isAdmin ? "Admin" : "Officer"} />;
}

/** Group label and item label/href for a page key, for breadcrumbs. */
function locate(active: string, isAdmin: boolean) {
  const key = activeItem(active, isAdmin);
  for (const entry of navFor(isAdmin)) {
    if (entry.key === key && entry.href) return { group: null, item: entry };
    const child = entry.children?.find((item) => item.key === key);
    if (child) return { group: entry, item: child };
  }
  return null;
}

/**
 * Breadcrumb trail: Dashboard > [group] > page [> record]. Pass `current` on a
 * detail page; the list page then becomes a link that restores its last search.
 */
export function AdminSubNavigation({ active, isAdmin = false, current }: { active: string; isAdmin?: boolean; current?: string }) {
  const found = locate(active, isAdmin);
  const crumbs: Crumb[] = [];
  if (active !== "dashboard") crumbs.push({ label: "Dashboard", href: "/admin/dashboard" });
  if (found?.group) crumbs.push({ label: found.group.label });
  if (found?.item) crumbs.push(current ? { label: found.item.label, href: found.item.href } : { label: found.item.label });
  if (current) crumbs.push({ label: current });
  if (crumbs.length < 2) return null;
  return <StaffBreadcrumbs crumbs={crumbs} rememberList={!current} />;
}
