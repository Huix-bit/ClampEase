import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireOfficer } from "@/lib/auth";
import { createDeploymentAction } from "@/lib/actions/clamps";
import { listOfficers } from "@/lib/queries";
import { todayInKualaLumpur } from "@/lib/format";
import AdminNavigation from "../../AdminNavigation";
import DeploymentForm from "../DeploymentForm";

export default async function NewClampPage() {
  const [officer, officers] = await Promise.all([requireOfficer(), listOfficers()]);

  return (
    <main className="admin-page">
      <header className="admin-header"><Link className="brand" href="/admin/dashboard"><span className="brand-mark">CE</span>ClampEase</Link><span className="admin-role">{officer.fullName}</span></header>
      <AdminNavigation active="clamps" isAdmin={officer.role === "ADMIN"} />
      <div className="admin-main form-page-main">
        <Link className="back-link" href="/admin/clamps"><ArrowLeft size={15} /> Clamp management</Link>
        <div className="admin-title-row"><div><p className="eyebrow">New deployment</p><h1>Register a clamp</h1></div></div>
        <section className="admin-section form-section">
          <DeploymentForm action={createDeploymentAction} officers={officers} initial={{ vehicleRegistration: "", vehicleDetails: "", fineDescription: "", fineAmount: 0, deploymentDate: todayInKualaLumpur(), officerId: officer.id }} />
        </section>
      </div>
    </main>
  );
}