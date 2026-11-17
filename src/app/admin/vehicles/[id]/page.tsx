import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireOfficer } from "@/lib/auth";
import { updateDeploymentAction } from "@/lib/actions/clamps";
import { clampDetail, listOfficers, vehicleDetail } from "@/lib/queries";
import { formatDate, formatRM } from "@/lib/format";
import AdminNavigation from "../../AdminNavigation";
import DeploymentForm from "../../clamps/DeploymentForm";

export default async function VehicleDetailsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [officer, detail] = await Promise.all([requireOfficer(), vehicleDetail(id)]);
  if (!detail?.clamp) notFound();
  const [clamp, officers] = await Promise.all([clampDetail(detail.clamp.id), listOfficers()]);
  if (!clamp) notFound();
  const isCurrent = clamp.currentVehicle?.id === detail.vehicle.id;
  const canEdit = isCurrent && Boolean(clamp.currentPayment && clamp.currentPayment.status !== "PAID" && clamp.clamp.status !== "PAID_AWAITING_REMOVAL" && clamp.clamp.status !== "RELEASED");

  return (
    <main className="admin-page">
      <header className="admin-header"><Link className="brand" href="/admin/dashboard"><span className="brand-mark">CE</span>ClampEase</Link><span className="admin-role">{officer.fullName}</span></header>
      <AdminNavigation active="vehicles" isAdmin={officer.role === "ADMIN"} />
      <div className="admin-main form-page-main">
        <Link className="back-link" href="/admin/vehicles"><ArrowLeft size={15} /> Vehicle management</Link>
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
        {canEdit ? <section className="admin-section form-section deployment-edit-section"><div className="section-heading"><div><h2>Edit vehicle and fine details</h2></div></div><DeploymentForm action={updateDeploymentAction.bind(null, detail.clamp.id)} initial={{ vehicleRegistration: detail.vehicle.vehicleRegistration, vehicleDetails: detail.vehicle.vehicleDetails, fineDescription: detail.vehicle.fineDescription, fineAmount: detail.payment?.amount ?? detail.vehicle.fineAmount, deploymentDate: detail.vehicle.deploymentDate, officerId: detail.vehicle.officerId }} officers={officers} clampCode={detail.clamp.clampCode} editing /></section> : <p className="read-only-note">This historical or paid deployment is read-only.</p>}
      </div>
    </main>
  );
}