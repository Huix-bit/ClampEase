import Link from "next/link";
import { notFound } from "next/navigation";
import { Cpu, QrCode } from "lucide-react";
import { requireOfficer } from "@/lib/auth";
import { updateDeploymentAction } from "@/lib/actions/clamps";
import { clampDetail, deploymentOptions, deviceHealth } from "@/lib/queries";
import { formatDate, formatDateTime, formatRM } from "@/lib/format";
import { actionLabel } from "@/lib/labels";
import { colourName } from "@/lib/vehicle-info";
import AdminNavigation, { AdminSubNavigation } from "../../AdminNavigation";
import DeploymentForm from "../DeploymentForm";
import PhysicalLockForm from "../PhysicalLockForm";
import RedeployForm from "../RedeployForm";
import StaffHeader from "@/app/admin/StaffHeader";

export default async function ClampDetailsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [officer, detail, options] = await Promise.all([requireOfficer(), clampDetail(id), deploymentOptions()]);
  if (!detail) notFound();

  const vehicle = detail.currentVehicle;
  const payment = detail.currentPayment;
  // Deployment edits and physical LOCK are OFFICER duties (Migration 016); ADMIN views read-only.
  const isOfficer = officer.role === "OFFICER";
  const isAdmin = officer.role === "ADMIN";
  const health = detail.clamp.deviceId ? deviceHealth(detail.clamp.lastSeenAt) : null;
  const canEdit = isOfficer && Boolean(vehicle && payment && (payment.status === "PENDING" || payment.status === "FAILED") && detail.clamp.status !== "PAID_AWAITING_REMOVAL" && detail.clamp.status !== "RELEASED");

  return (
    <main className="admin-page">
      <StaffHeader officer={officer} />
      <AdminNavigation active="clamps" isAdmin={officer.role === "ADMIN"} />
      <div className="admin-main form-page-main">
        <AdminSubNavigation active="clamps" isAdmin={officer.role === "ADMIN"} current={detail.clamp.clampCode} />
        <div className="admin-title-row"><div><p className="eyebrow">Clamp record</p><h1>{detail.clamp.clampCode}</h1></div><span className="status-pill large-status">{detail.clamp.status.replaceAll("_", " ")}</span>{(health || isAdmin) && <div className="title-actions">{health && <span className={`status-pill device-${health.toLowerCase()}`}>Device {health === "ONLINE" ? "online" : health === "OFFLINE" ? "offline" : "never connected"}</span>}{/* The device page itself 404s for non-ADMIN staff; the link is only a shortcut. */}{isAdmin && <Link className="small-action details-link device-link" href={`/admin/clamps/${detail.clamp.id}/device`}><Cpu size={15} aria-hidden="true" /> Device management</Link>}</div>}</div>

        <div className="detail-grid">
          <section className="admin-section detail-section">
            <div className="section-heading"><div><h2>Current deployment</h2></div></div>
            {vehicle ? <dl className="record-details">
              <div><dt>Vehicle registration</dt><dd>{vehicle.vehicleRegistration}</dd></div>
              <div><dt>Parking no.</dt><dd>{vehicle.parkingNo || "Not recorded"}</dd></div>
              <div><dt>Brand / model / colour</dt><dd>{[vehicle.vehicleBrand, vehicle.vehicleModel, colourName(vehicle.vehicleColour)].filter(Boolean).join(" · ") || "Not recorded"}</dd></div>
              <div><dt>Vehicle details</dt><dd>{vehicle.vehicleDetails}</dd></div>
              <div><dt>Fine description</dt><dd>{vehicle.fineDescription}</dd></div>
              <div><dt>Fine amount</dt><dd>{formatRM(payment?.amount ?? vehicle.fineAmount)}</dd></div>
              <div><dt>Payment status</dt><dd>{payment?.status || "—"}{payment?.simulated ? " · Simulated" : ""}</dd></div>
              <div><dt>Payment reference</dt><dd>{payment?.reference || "—"}</dd></div>
              <div><dt>Deployment date</dt><dd>{formatDate(vehicle.deploymentDate)}</dd></div>
              <div><dt>Responsible officer</dt><dd>{detail.vehicles.find((record) => record.id === vehicle.id)?.officerName || "—"}</dd></div>
              <div><dt>Device lock</dt><dd>{vehicle.deviceLockedAt ? `Confirmed by device · ${formatDateTime(vehicle.deviceLockedAt)}` : "Not reported by the device"}</dd></div>
              {detail.clamp.releasedAt && <div><dt>Removal confirmed</dt><dd>{detail.releasedByName || "—"} · {formatDateTime(detail.clamp.releasedAt)}</dd></div>}
            </dl> : <p className="empty-state">{detail.vehicles.length ? "No current deployment. Previous deployments and payments are kept in the activity history and vehicle records." : "No vehicle deployment is associated with this clamp."}</p>}
          </section>

          <section className="admin-section qr-section">
            <div className="section-heading"><div><h2>Driver QR code</h2></div></div>
            <p className="qr-caption">This clamp carries one fixed QR label. Drivers scan it (or enter the Clamp ID at /pay) and confirm their registration; only the vehicle of the current deployment can see this fine. Deployments do not create or print QR codes.</p>
            {isAdmin && <Link className="small-action qr-download" href={`/admin/clamps/${detail.clamp.id}/qr`}><QrCode size={15} /> View, print or rotate QR</Link>}
          </section>
        </div>

        {!isOfficer && detail.clamp.status === "AVAILABLE" && vehicle && payment && payment.status !== "PAID" && <p className="read-only-note">Waiting for the responsible Officer to confirm physical LOCK. Administrators have read-only access to deployments.</p>}

        {isOfficer && detail.clamp.status === "AVAILABLE" && vehicle && payment && payment.status !== "PAID" && <section className="admin-section lock-section"><div className="section-heading"><div><h2>Confirm physical clamp lock</h2></div></div><p className="lock-context">Review the vehicle and deployment details above. Confirm only after the clamp has actually been attached and physically locked.</p><PhysicalLockForm clampId={detail.clamp.id} /></section>}

        {detail.clamp.status === "RELEASED" && (officer.role === "ADMIN" || officer.role === "OFFICER") && <section className="admin-section lock-section"><div className="section-heading"><div><h2>Return clamp to service</h2></div></div><p className="lock-context">This clamp has been physically removed and released. Return it to service once it has been inspected and is ready for the next vehicle.</p><RedeployForm clampId={detail.clamp.id} /></section>}

        {canEdit && vehicle && <section className="admin-section form-section deployment-edit-section"><div className="section-heading"><div><h2>Edit deployment details</h2></div></div><DeploymentForm action={updateDeploymentAction.bind(null, detail.clamp.id)} initial={{ fineTypeId: vehicle.fineTypeId ?? null, vehicleRegistration: vehicle.vehicleRegistration, vehicleDetails: vehicle.vehicleDetails, parkingNo: vehicle.parkingNo, vehicleBrand: vehicle.vehicleBrand, vehicleModel: vehicle.vehicleModel, vehicleColour: vehicle.vehicleColour, deploymentDate: vehicle.deploymentDate }} fineTypes={options.fineTypes} recordedFine={{ description: vehicle.fineDescription, amount: payment?.amount ?? vehicle.fineAmount }} officerName={detail.vehicles.find((record) => record.id === vehicle.id)?.officerName || "—"} clampCode={detail.clamp.clampCode} deviceId={detail.clamp.deviceId} editing /></section>}

        <section className="admin-section history-section"><div className="section-heading"><div><h2>Activity history</h2></div><span>{detail.activity.length} records</span></div>{detail.activity.length ? <ul className="activity-list">{detail.activity.map((item, index) => <li key={`${item.createdAt}-${index}`}><span className="activity-marker" /><div><strong>{actionLabel(item.action)}</strong><p>{item.description}</p><small>{item.userName} · {formatDateTime(item.createdAt)}</small></div></li>)}</ul> : <p className="empty-state">No activity recorded.</p>}</section>
      </div>
    </main>
  );
}
