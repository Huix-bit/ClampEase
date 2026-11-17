import { notFound } from "next/navigation";
import { AdminSectionView, type SectionQuery } from "../../[section]/SectionView";

/** Management (ADMIN only): Staff, Fine types, Activity logs. The view returns 404 for other staff. */
const MANAGEMENT_SECTIONS: ReadonlySet<string> = new Set(["staff", "fine-types", "activity"]);

export default async function ManagementPage({ params, searchParams }: { params: Promise<{ sub: string }>; searchParams: Promise<SectionQuery> }) {
  const [{ sub }, query] = await Promise.all([params, searchParams]);
  if (!MANAGEMENT_SECTIONS.has(sub)) notFound();
  return <AdminSectionView section={sub} query={query} />;
}
