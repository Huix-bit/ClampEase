import { redirect } from "next/navigation";
import Link from "next/link";
import { Activity, AlertTriangle, Banknote, LogOut, Radio, ShieldCheck } from "lucide-react";
import { requireOfficer } from "@/lib/auth";
import { logoutAction } from "@/lib/actions/auth";
import { dashboardData, deviceDirectory } from "@/lib/queries";
import { formatDateTime, formatRM } from "@/lib/format";
import AdminNavigation from "../AdminNavigation";

export default async function AdminDashboardPage() {
  const officer = await requireOfficer();
  const [data, devices] = await Promise.all([dashboardData(), deviceDirectory()]);
  const offline = devices.filter((device) => device.health !== "ONLINE").length;
  if (!officer) redirect("/admin/login");

  const metrics = [
    { label: "Total clamps", value: data.total },
    { label: "Available", value: data.available },
    { label: "Locked", value: data.locked },
    { label: "Pending payments", value: data.pendingPayments },
    { label: "Completed payments", value: data.completedPayments },
    { label: "Active alerts", value: data.activeAlerts },
    { label: "Devices offline", value: `${offline}/${devices.length}` },
  ];

  return (
    <main className="admin-page">
      <header className="admin-header">
        <Link className="brand" href="/admin/dashboard"><span className="brand-mark"><ShieldCheck size={19} /></span>ClampEase</Link>
        <div className="admin-user"><span>{officer.fullName}</span><form action={logoutAction}><button type="submit" aria-label="Sign out"><LogOut size={17} /> <span>Sign out</span></button></form></div>
      </header>
      <AdminNavigation active="dashboard" isAdmin={officer.role === "ADMIN"} />
      <div className="admin-main">
        <div className="admin-title-row"><div><p className="eyebrow">Operations</p><h1>Dashboard</h1></div><span className="demo-chip">Prototype data</span></div>
        <section className="metrics-grid" aria-label="Clamp and payment summary">
          {metrics.map((metric) => <article className="metric" key={metric.label}><p>{metric.label}</p><strong>{metric.value}</strong></article>)}
        </section>
        <section className="admin-section device-status-section" aria-label="Device status">
          <div className="section-heading"><div><Radio size={18} /><h2>Devices</h2></div><span>Offline after 3 min without a heartbeat</span></div>
          {devices.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Clamp</th><th>Device</th><th>Status</th><th>Last seen</th><th>Signal</th><th>Lock</th></tr></thead><tbody>{devices.map((device) => <tr key={device.id}><td>{device.clampCode}</td><td>{device.deviceId}</td><td><span className={`status-pill device-${device.health.toLowerCase()}`}>{device.health === "NEVER" ? "Never connected" : device.health === "ONLINE" ? "Online" : "Offline"}</span></td><td>{formatDateTime(device.lastSeenAt)}</td><td>{device.rssi == null ? "—" : `${device.rssi} dBm`}</td><td>{device.lockState ?? "—"}</td></tr>)}</tbody></table></div> : <p className="empty-state">No clamp has a device ID yet.</p>}
        </section>
        <div className="dashboard-columns">
          <section className="admin-section">
            <div className="section-heading"><div><Activity size={18} /><h2>Recent activity</h2></div><span>{data.activity.length} entries</span></div>
            {data.activity.length ? <ul className="activity-list">{data.activity.map((item) => <li key={`${item.action}-${item.createdAt}`}><span className="activity-marker" /><div><strong>{item.action.replaceAll("_", " ")}</strong><p>{item.description}</p><small>{item.userName} · {formatDateTime(item.createdAt)}</small></div></li>)}</ul> : <p className="empty-state">No activity has been recorded.</p>}
          </section>
          <section className="admin-section">
            <div className="section-heading"><div><Banknote size={18} /><h2>Recent payments</h2></div><span>{data.payments.length} records</span></div>
            {data.payments.length ? <div className="payment-list">{data.payments.map((payment) => <div className="payment-item" key={payment.id}><div><strong>{payment.paymentReference}</strong><small>{payment.clampCode} · {payment.vehicleRegistration}</small></div><div className="payment-value"><strong>{formatRM(payment.amount)}</strong><small>{payment.paymentStatus.replaceAll("_", " ")}{payment.simulated ? " · Simulated" : ""}</small></div></div>)}</div> : <p className="empty-state">No payments have been recorded.</p>}
            <div className="prototype-note"><AlertTriangle size={16} /><span>Payment figures are prototype records. Payment success never releases a clamp.</span></div>
          </section>
        </div>
      </div>
    </main>
  );
}