import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireOfficer } from "@/lib/auth";
import { createDeploymentAction } from "@/lib/actions/clamps";
import { deploymentOptions } from "@/lib/queries";
import { todayInKualaLumpur } from "@/lib/format";
import AdminNavigation from "../../AdminNavigation";
import DeploymentForm from "../DeploymentForm";

/** OFFICER only: ADMIN gets the same 404 as an unknown page (deploy_clamp also refuses ADMIN). */
export default async function NewClampPage() {
  const officer = await requireOfficer();
  if (officer.role !== "OFFICER") notFound();
  const options = await deploymentOptions();

  return (
    <main className="admin-page">
      <header className="admin-header"><Link className="brand" href="/admin/dashboard"><span className="brand-mark">CE</span>ClampEase</Link><span className="admin-role">{officer.fullName}</span></header>
      <AdminNavigation active="clamps" isAdmin={false} />
      <div className="admin-main form-page-main">
        <Link className="back-link" href="/admin/clamps"><ArrowLeft size={15} /> Clamp management</Link>
        <div className="admin-title-row"><div><p className="eyebrow">New deployment</p><h1>Register a clamp</h1></div></div>
        <section className="admin-section form-section">
          <DeploymentForm action={createDeploymentAction} clamps={options.clamps} fineTypes={options.fineTypes} officerName={officer.fullName}
            initial={{ fineTypeId: null, vehicleRegistration: "", vehicleDetails: "", deploymentDate: todayInKualaLumpur() }} />
        </section>
      </div>
    </main>
  );
}
