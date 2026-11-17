import { AdminSectionView, type SectionQuery } from "../../[section]/SectionView";

/** Clamps → Release (formerly /admin/release). */
export default async function ClampReleasePage({ searchParams }: { searchParams: Promise<SectionQuery> }) {
  return <AdminSectionView section="release" query={await searchParams} />;
}
