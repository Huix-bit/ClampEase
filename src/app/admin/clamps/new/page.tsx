import { notFound } from "next/navigation";
import { requireOfficer } from "@/lib/auth";
import { createDeploymentAction } from "@/lib/actions/clamps";
import { deploymentOptions } from "@/lib/queries";
import { todayInKualaLumpur } from "@/lib/format";
import AdminNavigation, { AdminSubNavigation } from "../../AdminNavigation";
import DeploymentForm from "../DeploymentForm";
import StaffHeader from "@/app/admin/StaffHeader";

/** OFFICER only: ADMIN gets the same 404 as an unknown page (deploy_clamp also refuses ADMIN). */
export default async function NewClampPage() {
  const officer = await requireOfficer();
  if (officer.role !== "OFFICER") notFound();
  const options = await deploymentOptions();

  return (
    <main className="admin-page">
      <StaffHeader officer={officer} />
      <AdminNavigation active="deploy" isAdmin={false} />
      <div className="admin-main form-page-main">
        <AdminSubNavigation active="deploy" isAdmin={false} />
        <div className="admin-title-row"><div><p className="eyebrow">Clamp Operations</p><h1>Deploy a clamp</h1></div></div>
        <section className="admin-section form-section">
          <DeploymentForm action={createDeploymentAction} clamps={options.clamps} fineTypes={options.fineTypes} officerName={officer.fullName}
            initial={{ fineTypeId: null, vehicleRegistration: "", vehicleDetails: "", deploymentDate: todayInKualaLumpur() }} />
        </section>
      </div>
    </main>
  );
}
