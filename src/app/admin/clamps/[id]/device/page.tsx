import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireOfficer } from "@/lib/auth";
import { clampDetail, deviceHealth } from "@/lib/queries";
import { formatDateTime } from "@/lib/format";
import AdminNavigation from "../../../AdminNavigation";
import DeviceSecretForm from "./DeviceSecretForm";

/** ADMIN only: device connection status and the per-device secret (Migration 018). Officers get a 404. */
export default async function ClampDevicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const officer = await requireOfficer();
  if (officer.role !== "ADMIN") notFound();
  const detail = await clampDetail(id);
  if (!detail) notFound();
  const clamp = detail.clamp;
  const health = deviceHealth(clamp.lastSeenAt);
  const uptime = clamp.deviceUptimeS == null ? "—" : `${Math.floor(clamp.deviceUptimeS / 3600)} h ${Math.floor((clamp.deviceUptimeS % 3600) / 60)} min`;

  return (
    <main className="admin-page">
      <header className="admin-header"><Link className="brand" href="/admin/dashboard"><span className="brand-mark">CE</span>ClampEase</Link><span className="admin-role">{officer.fullName}</span></header>
      <AdminNavigation active="inventory" isAdmin />
      <div className="admin-main form-page-main">
        <Link className="back-link" href="/admin/clamps/inventory"><ArrowLeft size={15} /> Clamp inventory</Link>
        <div className="admin-title-row"><div><p className="eyebrow">Device</p><h1>{clamp.clampCode}</h1></div><span className={`status-pill device-${health.toLowerCase()}`}>{health === "NEVER" ? "Never connected" : health === "ONLINE" ? "Online" : "Offline"}</span></div>
        <section className="admin-section detail-section">
          <dl className="record-details">
            <div><dt>Device ID</dt><dd>{clamp.deviceId || "Not assigned"}</dd></div>
            <div><dt>Last seen</dt><dd>{clamp.lastSeenAt ? formatDateTime(clamp.lastSeenAt) : "—"}</dd></div>
            <div><dt>Signal (RSSI)</dt><dd>{clamp.deviceRssi == null ? "—" : `${clamp.deviceRssi} dBm`}</dd></div>
            <div><dt>Uptime</dt><dd>{uptime}</dd></div>
            <div><dt>Last boot</dt><dd>{clamp.deviceBootedAt ? formatDateTime(clamp.deviceBootedAt) : "—"}</dd></div>
            <div><dt>Device lock state</dt><dd>{clamp.deviceLockState ? `${clamp.deviceLockState} · ${formatDateTime(clamp.deviceLockChangedAt ?? null)}` : "—"}</dd></div>
            <div><dt>Device secret</dt><dd>{clamp.deviceSecretSetAt ? `Issued ${formatDateTime(clamp.deviceSecretSetAt)}` : "Not issued"}</dd></div>
          </dl>
        </section>
        <section className="admin-section lock-section">
          <div className="section-heading"><div><h2>{clamp.deviceSecretSetAt ? "Rotate device secret" : "Issue device secret"}</h2></div></div>
          {clamp.deviceId
            ? <><p className="lock-context">The device signs every event with this secret (HMAC-SHA256). It is stored encrypted, shown only once, and every change is audited.</p><DeviceSecretForm clampId={clamp.id} deviceId={clamp.deviceId} hasSecret={Boolean(clamp.deviceSecretSetAt)} /></>
            : <p className="empty-state">Set a device ID for this clamp in Clamp inventory first.</p>}
        </section>
      </div>
    </main>
  );
}
