import { redirect } from "next/navigation";
import { Activity, AlertTriangle, Banknote, Radio } from "lucide-react";
import { requireOfficer } from "@/lib/auth";
import { dashboardData, deviceDirectory } from "@/lib/queries";
import { formatDateTime, formatRM } from "@/lib/format";
import { actionLabel, paymentStatusLabel } from "@/lib/labels";
import AdminNavigation from "../AdminNavigation";
import StaffHeader from "@/app/admin/StaffHeader";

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

  // Collapse consecutive identical entries (same action, text and person) into one row with a count.
  const activity: { item: (typeof data.activity)[number]; count: number }[] = [];
  for (const item of data.activity) {
    const previous = activity.at(-1);
    if (previous && previous.item.action === item.action && previous.item.description === item.description && previous.item.userName === item.userName) previous.count += 1;
    else activity.push({ item, count: 1 });
  }

  return (
    <main className="admin-page">
      <StaffHeader officer={officer} />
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
            {activity.length ? <ul className="activity-list">{activity.map(({ item, count }) => <li key={`${item.action}-${item.createdAt}`}><span className="activity-marker" /><div><strong>{actionLabel(item.action)}{count > 1 ? ` ×${count}` : ""}</strong><p>{item.description}</p><small>{item.userName} · {formatDateTime(item.createdAt)}</small></div></li>)}</ul> : <p className="empty-state">No activity has been recorded.</p>}
          </section>
          <section className="admin-section">
            <div className="section-heading"><div><Banknote size={18} /><h2>Recent payments</h2></div><span>{data.payments.length} records</span></div>
            {data.payments.length ? <div className="payment-list">{data.payments.map((payment) => <div className="payment-item" key={payment.id}><div><strong>{payment.paymentReference}</strong><small>{payment.clampCode} · {payment.vehicleRegistration}</small></div><div className="payment-value"><strong>{formatRM(payment.amount)}</strong><small>{paymentStatusLabel(payment.paymentStatus)}{payment.simulated ? " · Simulated" : ""}</small></div></div>)}</div> : <p className="empty-state">No payments have been recorded.</p>}
            <div className="prototype-note"><AlertTriangle size={16} /><span>Payment figures are prototype records. Payment success never releases a clamp.</span></div>
          </section>
        </div>
      </div>
    </main>
  );
}