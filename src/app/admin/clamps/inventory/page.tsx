import { AdminSectionView, type SectionQuery } from "../../[section]/SectionView";

/** Clamps → Inventory (formerly /admin/inventory). ADMIN only; the view returns 404 for other staff. */
export default async function ClampInventoryPage({ searchParams }: { searchParams: Promise<SectionQuery> }) {
  return <AdminSectionView section="inventory" query={await searchParams} />;
}
