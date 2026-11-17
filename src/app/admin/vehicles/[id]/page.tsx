import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireOfficer } from "@/lib/auth";
import { updateDeploymentAction } from "@/lib/actions/clamps";
import { clampDetail, deploymentOptions, vehicleDetail } from "@/lib/queries";
import { formatDate, formatRM } from "@/lib/format";
import AdminNavigation from "../../AdminNavigation";
import DeploymentForm from "../../clamps/DeploymentForm";

export default async function VehicleDetailsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [officer, detail] = await Promise.all([requireOfficer(), vehicleDetail(id)]);
  if (!detail?.clamp) notFound();
  const [clamp, options] = await Promise.all([clampDetail(detail.clamp.id), deploymentOptions()]);
  if (!clamp) notFound();
  const isCurrent = clamp.currentVehicle?.id === detail.vehicle.id;
  const isOfficer = officer.role === "OFFICER";
  const canEdit = isCurrent && Boolean(clamp.currentPayment && (clamp.currentPayment.status === "PENDING" || clamp.currentPayment.status === "FAILED") && clamp.clamp.status !== "PAID_AWAITING_REMOVAL" && clamp.clamp.status !== "RELEASED");

  return (
    <main className="admin-page">
      <header className="admin-header"><Link className="brand" href="/admin/dashboard"><span className="brand-mark">CE</span>ClampEase</Link><span className="admin-role">{officer.fullName}</span></header>
      <AdminNavigation active="vehicles" isAdmin={officer.role === "ADMIN"} />
      <div className="admin-main form-page-main">
        <Link className="back-link" href="/admin/clamps#vehicles"><ArrowLeft size={15} /> Vehicle records</Link>
        <div className="admin-title-row"><div><p className="eyebrow">Vehicle record</p><h1>{detail.vehicle.vehicleRegistration}</h1></div><Link className="small-action details-link" href={`/admin/clamps/${detail.clamp.id}`}>Open {detail.clamp.clampCode}</Link></div>
        <section className="admin-section detail-section">
          <dl className="record-details">
            <div><dt>Vehicle details</dt><dd>{detail.vehicle.vehicleDetails}</dd></div>
            <div><dt>Clamp ID</dt><dd>{detail.clamp.clampCode}</dd></div>
            <div><dt>Clamp status</dt><dd>{detail.clamp.status.replaceAll("_", " ")}</dd></div>
            <div><dt>Fine description</dt><dd>{detail.vehicle.fineDescription}</dd></div>
            <div><dt>Fine amount</dt><dd>{formatRM(detail.payment?.amount ?? detail.vehicle.fineAmount)}</dd></div>
            <div><dt>Payment status</dt><dd>{detail.payment?.paymentStatus || "—"}</dd></div>
            <div><dt>Deployment date</dt><dd>{formatDate(detail.vehicle.deploymentDate)}</dd></div>
            <div><dt>Responsible officer</dt><dd>{detail.officerName || "—"}</dd></div>
          </dl>
        </section>
        {canEdit && isOfficer ? <section className="admin-section form-section deployment-edit-section"><div className="section-heading"><div><h2>Edit vehicle and fine details</h2></div></div><DeploymentForm action={updateDeploymentAction.bind(null, detail.clamp.id)} initial={{ fineTypeId: detail.vehicle.fineTypeId ?? null, vehicleRegistration: detail.vehicle.vehicleRegistration, vehicleDetails: detail.vehicle.vehicleDetails, deploymentDate: detail.vehicle.deploymentDate }} fineTypes={options.fineTypes} recordedFine={{ description: detail.vehicle.fineDescription, amount: detail.payment?.amount ?? detail.vehicle.fineAmount }} officerName={detail.officerName || "—"} clampCode={detail.clamp.clampCode} deviceId={detail.clamp.deviceId} editing /></section> : <p className="read-only-note">{canEdit ? "Administrators have read-only access to deployments. The responsible Officer edits unpaid deployments." : "This historical or paid deployment is read-only."}</p>}
      </div>
    </main>
  );
}