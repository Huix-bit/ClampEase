import { notFound } from "next/navigation";
import { AdminSectionView, type SectionQuery } from "./SectionView";

/** Top-level list tabs. Old section URLs are redirected in next.config.ts. */
const TOP_LEVEL_SECTIONS: ReadonlySet<string> = new Set(["clamps", "payments", "alerts", "settings"]);

export default async function AdminSectionPage({ params, searchParams }: { params: Promise<{ section: string }>; searchParams: Promise<SectionQuery> }) {
  const [{ section }, query] = await Promise.all([params, searchParams]);
  if (!TOP_LEVEL_SECTIONS.has(section)) notFound();
  return <AdminSectionView section={section} query={query} />;
}
