import { notFound } from "next/navigation";
import Link from "next/link";
import { AlertTriangle, Search } from "lucide-react";
import { requireOfficer } from "@/lib/auth";
import { activityDirectory, alertDirectory, assistanceDirectory, awaitingRemovalPayments, refundReviewLogs, clampDirectory, deviceDirectory, fineTypeDirectory, inventoryDirectory, paymentDirectory, releaseDirectory, settingsSnapshot, staffDirectory, vehicleDirectory } from "@/lib/queries";
import { approveStaffAction, revokeStaffAction } from "@/lib/actions/staff";
import { formatDate, formatDateTime, formatRM } from "@/lib/format";
import { actionLabel, alertTypeLabel } from "@/lib/labels";
import AlertsAutoRefresh from "./AlertsAutoRefresh";
import AutoSubmitSelect from "./AutoSubmitSelect";
import { acknowledgeAlertAction, acknowledgeAssistanceAction, confirmPhysicalRemovalAction } from "@/lib/actions/operations";
import AdminNavigation, { ADMIN_ONLY_SECTIONS, AdminSubNavigation, sectionPath } from "../AdminNavigation";

const SEARCHABLE_SECTIONS: ReadonlySet<string> = new Set(["clamps", "payments", "alerts", "release", "activity"]);
import { ClampDeviceForm, EditFineTypeForm, FineTypeActiveButton, NewClampForm, NewFineTypeForm } from "./CatalogForms";
import { ChangePasswordForm, EditNameForm } from "./ProfileForms";
import SettingsForm from "./SettingsForm";
import StaffActionButton from "./StaffActionButton";
import StaffHeader from "@/app/admin/StaffHeader";

const titles: Record<string, string> = {
  clamps: "Clamp overview",
  payments: "Payment management",
  alerts: "Alerts & assistance",
  release: "Release clamp",
  activity: "Activity logs",
  inventory: "Clamp inventory",
  "fine-types": "Fine types",
  staff: "Users",
  settings: "Settings",
};

/** Officers see the clamp list as their inventory and Settings as their own account. */
const officerTitles: Record<string, string> = { clamps: "Clamp inventory", settings: "My account" };

/** Small label above each page title: the sidebar group the page belongs to. */
function eyebrowFor(section: string, isAdmin: boolean) {
  if (["clamps", "inventory", "release"].includes(section)) return isAdmin ? "Clamp Management" : "Clamp Operations";
  if (["staff", "fine-types", "activity"].includes(section)) return "Administration";
  if (section === "settings") return "Account";
  return "Operations";
}

function SearchForm({ section, value, status, sort }: { section: string; value: string; status?: string; sort?: string }) {
  return (
    <form className={`directory-search${section === "clamps" ? " clamp-search" : ""}`} action={sectionPath(section)}>
      <label className="visually-hidden" htmlFor="directory-query">Search records</label>
      <input id="directory-query" type="search" name="q" defaultValue={value} placeholder="Search records" />
      {section === "clamps" && <>
        <label className="visually-hidden" htmlFor="clamp-status">Filter clamp status</label>
        <AutoSubmitSelect id="clamp-status" name="status" defaultValue={status || "ALL"}>
          <option value="ALL">All statuses</option>
          <option value="AVAILABLE">Available</option>
          <option value="LOCKED">Locked</option>
          <option value="PAID_AWAITING_REMOVAL">Awaiting removal</option>
          <option value="RELEASED">Released</option>
        </AutoSubmitSelect>
        <label className="visually-hidden" htmlFor="clamp-sort">Sort clamps</label>
        <AutoSubmitSelect id="clamp-sort" name="sort" defaultValue={sort || "deployed_desc"}>
          <option value="deployed_desc">Newest deployment</option>
          <option value="deployed_asc">Oldest deployment</option>
          <option value="code_asc">Clamp ID</option>
          <option value="amount_desc">Fine amount</option>
        </AutoSubmitSelect>
      </>}
      <button type="submit" aria-label="Search"><Search size={16} /></button>
    </form>
  );
}

function EmptyTable({ columns, message = "No records found." }: { columns: string[]; message?: string }) {
  return <div className="table-scroll"><table className="data-table"><thead><tr>{columns.map((column) => <th key={column}>{column}</th>)}</tr></thead><tbody><tr><td colSpan={columns.length} className="table-empty">{message}</td></tr></tbody></table></div>;
}

export type SectionQuery = { q?: string; status?: string; sort?: string; page?: string; vpage?: string; role?: string };

/**
 * Shared renderer for every admin list section. Routes only choose the section key;
 * role checks (ADMIN-only sections 404 for other staff) stay here.
 */
export async function AdminSectionView({ section, query }: { section: string; query: SectionQuery }) {
  const officer = await requireOfficer();
  const isAdmin = officer.role === "ADMIN";
  if (!titles[section]) notFound();
  // Users > Officers is the same staff page filtered to OFFICER accounts.
  const officersOnly = section === "staff" && query.role === "OFFICER";
  const title = officersOnly ? "Officers" : (!isAdmin && officerTitles[section]) || titles[section];
  const navKey = officersOnly ? "officers" : section;
  // ADMIN only: other staff get the same 404 as an unknown section.
  if (ADMIN_ONLY_SECTIONS.has(section) && officer.role !== "ADMIN") notFound();
  const q = query.q?.trim() || "";

  let content;
  if (section === "clamps") {
    const result = await clampDirectory({ q, status: query.status, sort: query.sort, page: query.page });
    const vehicles = await vehicleDirectory({ q, status: query.status, sort: query.sort, page: query.vpage });
    const clampTable = result.rows.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Clamp ID</th><th>Status</th><th>Vehicle</th><th>Fine</th><th>Payment</th><th>Officer</th></tr></thead><tbody>{result.rows.map((row) => <tr key={row.id}><td className="code-cell"><Link className="record-link" href={`/admin/clamps/${row.id}`}>{row.clampCode}</Link></td><td><span className="status-pill">{row.status.replaceAll("_", " ")}</span></td><td>{row.vehicleRegistration || "—"}</td><td>{row.fineAmount === null ? "—" : formatRM(row.fineAmount)}</td><td>{row.paymentStatus || "—"}</td><td>{row.officerName || "—"}</td></tr>)}</tbody></table></div> : <EmptyTable columns={["Clamp ID", "Status", "Vehicle", "Fine", "Payment", "Officer"]} />;
    const vehicleTable = vehicles.rows.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Registration</th><th>Vehicle</th><th>Clamp</th><th>Fine description</th><th>Amount</th><th>Deployment</th><th>Status</th><th>Payment</th></tr></thead><tbody>{vehicles.rows.map((row) => <tr key={row.id}><td><Link className="record-link" href={`/admin/vehicles/${row.id}`}>{row.vehicleRegistration}</Link></td><td>{row.vehicleDetails || "—"}</td><td className="code-cell">{row.clampCode}</td><td>{row.fineDescription}</td><td>{formatRM(row.fineAmount)}</td><td>{formatDate(row.deploymentDate)}</td><td><span className="status-pill">{row.deploymentStatus.replaceAll("_", " ")}</span></td><td>{row.paymentStatus || "—"}</td></tr>)}</tbody></table></div> : <EmptyTable columns={["Registration", "Vehicle", "Clamp", "Fine description", "Amount", "Deployment", "Status", "Payment"]} />;
    content = <>{clampTable}<h2 id="vehicles" className="subsection-heading">Vehicle records</h2>{vehicleTable}</>;
  } else if (section === "payments") {
    const [result, awaiting, refunds] = await Promise.all([paymentDirectory({ q, status: query.status, page: query.page }), awaitingRemovalPayments(), officer.role === "ADMIN" ? refundReviewLogs() : Promise.resolve([])]);
    const review = <>
      {officer.role === "ADMIN" && refunds.length > 0 && <>
        <h2 className="subsection-heading">Needs refund review</h2>
        <p className="section-note">Stripe charged a driver but the payment was not applied (duplicate payment or amount/currency mismatch). Refund it in the Stripe dashboard using the reference below.</p>
        <div className="table-scroll"><table className="data-table" aria-label="Needs refund review"><thead><tr><th>Time</th><th>Type</th><th>Clamp</th><th>Details</th></tr></thead><tbody>{refunds.map((row) => <tr key={row.id}><td>{formatDateTime(row.createdAt)}</td><td>{row.action === "PAYMENT_DUPLICATE" ? "Duplicate payment" : "Mismatch"}</td><td>{row.clampCode || "—"}</td><td>{row.description}</td></tr>)}</tbody></table></div>
      </>}
      <h2 className="subsection-heading">Paid – awaiting removal</h2>
      <p className="section-note">Verified by Stripe (or the local demo simulation). Payment never unlocks the clamp: remove it on site, then record the removal here.</p>
      {awaiting.length ? <div className="table-scroll"><table className="data-table" aria-label="Paid awaiting removal"><thead><tr><th>Clamp</th><th>Registration</th><th>Amount</th><th>Stripe reference</th><th>Paid</th><th>Action</th></tr></thead><tbody>{awaiting.map((row) => <tr key={row.id}><td className="code-cell"><Link className="record-link" href={`/admin/clamps/${row.clampId}`}>{row.clampCode}</Link></td><td>{row.vehicleRegistration}</td><td>{formatRM(row.amount)}</td><td>{row.stripeReference || (row.simulated ? "Simulated (demo)" : "—")}</td><td>{formatDateTime(row.paidAt)}</td><td>{officer.role === "OFFICER" ? <form action={confirmPhysicalRemovalAction.bind(null, row.clampId)} className="removal-form"><label><input type="checkbox" name="physicallyRemoved" value="yes" required /> Physically removed</label><button className="small-action" type="submit">Record removal</button></form> : <span>Officer confirmation required</span>}</td></tr>)}</tbody></table></div> : <EmptyTable columns={["Clamp", "Registration", "Amount", "Stripe reference", "Paid", "Action"]} message="No paid clamps are waiting for removal." />}
      <h2 className="subsection-heading">All payments</h2>
    </>;
    content = <>{review}{result.rows.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Reference</th><th>Clamp</th><th>Registration</th><th>Amount</th><th>Method</th><th>Stripe reference</th><th>Status</th><th>Payment date</th></tr></thead><tbody>{result.rows.map((row) => <tr key={row.id}><td>{row.paymentReference}</td><td className="code-cell">{row.clampCode}</td><td>{row.vehicleRegistration}</td><td>{formatRM(row.amount)}</td><td>{row.simulated ? "Simulated" : row.paymentMethod || (row.stripeReference ? "Stripe" : "—")}</td><td>{row.stripeReference || "—"}</td><td>{row.paymentStatus}</td><td>{formatDateTime(row.paidAt || row.createdAt)}</td></tr>)}</tbody></table></div> : <EmptyTable columns={["Reference", "Clamp", "Registration", "Amount", "Method", "Stripe reference", "Status", "Payment date"]} />}</>;
  } else if (section === "alerts") {
    const [result, requests] = await Promise.all([alertDirectory({ q, status: query.status, page: query.page }), assistanceDirectory()]);
    const assistance = <>
      <AlertsAutoRefresh />
      <h2 id="assistance" className="subsection-heading">Driver assistance requests</h2>
      {requests.length ? <div className="table-scroll"><table className="data-table" aria-label="Assistance requests"><thead><tr><th>Requested</th><th>Clamp</th><th>Vehicle</th><th>Status</th><th>Action</th></tr></thead><tbody>{requests.map((row) => <tr key={row.id}><td>{formatDateTime(row.requestedAt)}</td><td className="code-cell">{row.clampCode}</td><td>{row.vehicleRegistration || "—"}</td><td>{row.status === "OPEN" ? "OPEN" : `ACKNOWLEDGED · ${row.acknowledgedByName || "staff"}`}</td><td>{row.status === "OPEN" ? <form action={acknowledgeAssistanceAction.bind(null, row.id)}><button className="small-action" type="submit">Acknowledge</button></form> : <span>—</span>}</td></tr>)}</tbody></table></div> : <EmptyTable columns={["Requested", "Clamp", "Vehicle", "Status", "Action"]} message="No driver has asked for assistance." />}
      <h2 className="subsection-heading">Tamper alerts</h2>
    </>;
    content = <>{assistance}{result.rows.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Detected</th><th>Clamp</th><th>Alert</th><th>Description</th><th>Source</th><th>Status</th><th>Action</th></tr></thead><tbody>{result.rows.map((row) => <tr key={row.id}><td>{formatDateTime(row.detectedAt)}</td><td className="code-cell">{row.clampCode}</td><td>{alertTypeLabel(row.alertType)}</td><td>{row.description}</td><td>{row.source === "SAMPLE" ? "Sample" : "Hardware"}</td><td>{row.alertStatus}</td><td>{row.alertStatus === "OPEN" ? <form action={acknowledgeAlertAction.bind(null, row.id)}><button className="small-action" type="submit">Acknowledge</button></form> : <span>{"—"}</span>}</td></tr>)}</tbody></table></div> : <EmptyTable columns={["Detected", "Clamp", "Alert", "Description", "Source", "Status", "Action"]} />}</>;
  } else if (section === "release") {
    const result = await releaseDirectory({ q, status: "PAID_AWAITING_REMOVAL", page: query.page });
    content = <>
      <div className="manual-release-warning"><AlertTriangle size={17} /><span>Payment never unlocks the clamp. Manually unlock and remove it first; this action only records the completed physical removal.</span></div>
      {result.rows.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Clamp</th><th>Registration</th><th>Amount paid</th><th>Deployment date</th><th>Action</th></tr></thead><tbody>{result.rows.map((row) => <tr key={row.id}><td className="code-cell">{row.clampCode}</td><td>{row.vehicleRegistration}</td><td>{formatRM(row.fineAmount)}</td><td>{row.deploymentDate ? formatDate(row.deploymentDate) : "—"}</td><td>{officer.role === "OFFICER" ? <form action={confirmPhysicalRemovalAction.bind(null, row.id)} className="removal-form"><label><input type="checkbox" name="physicallyRemoved" value="yes" required /> Physically removed</label><button className="small-action" type="submit">Record removal</button></form> : <span>Officer confirmation required</span>}</td></tr>)}</tbody></table></div> : <EmptyTable columns={["Clamp", "Registration", "Amount paid", "Deployment date", "Action"]} message="No clamps are awaiting physical removal." />}
    </>;
  } else if (section === "activity") {
    const result = await activityDirectory({ q, action: query.status, page: query.page });
    content = result.rows.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Time</th><th>Officer</th><th>Action</th><th>Clamp</th><th>Description</th></tr></thead><tbody>{result.rows.map((row, index) => <tr key={`${row.createdAt}-${index}`}><td>{formatDateTime(row.createdAt)}</td><td>{row.userName}</td><td>{actionLabel(row.action)}</td><td>{row.clampCode || "—"}</td><td>{row.description}</td></tr>)}</tbody></table></div> : <EmptyTable columns={["Time", "Officer", "Action", "Clamp", "Description"]} />;
  } else if (section === "fine-types") {
    const allFineTypes = await fineTypeDirectory();
    const fineTypes = allFineTypes.filter((row) => row.active);
    const inactiveFineTypes = allFineTypes.filter((row) => !row.active);
    content = <>
      <p className="section-note">Officers choose from the active fine types when deploying a clamp; the description and amount are copied onto the deployment. Editing a fine type never changes fines already issued. Sample entries are illustrative: confirm each amount against your council&apos;s compound schedule.</p>
      <h2>Add fine type</h2>
      <NewFineTypeForm />
      <h2>Fine types</h2>
      {fineTypes.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Code</th><th>Description and amount</th><th>Status</th><th>Action</th></tr></thead><tbody>{fineTypes.map((row) => <tr key={row.id}><td>{row.code}{row.isSample && <span className="sample-badge">Sample</span>}</td><td><EditFineTypeForm id={row.id} code={row.code} description={row.description} amountRm={row.amountRm} /></td><td>{row.active ? "Active" : "Inactive"}</td><td><FineTypeActiveButton id={row.id} code={row.code} active={row.active} /></td></tr>)}</tbody></table></div> : <EmptyTable columns={["Code", "Description and amount", "Status", "Action"]} message="No active fine types." />}
      {inactiveFineTypes.length > 0 && <details className="inactive-fine-types">
        <summary>Inactive fine types ({inactiveFineTypes.length})</summary>
        <p className="section-note">Not offered to officers. Kept so earlier deployments and payments stay linked to their fine type.</p>
        <div className="table-scroll"><table className="data-table" aria-label="Inactive fine types"><thead><tr><th>Code</th><th>Description</th><th>Amount</th><th>Action</th></tr></thead><tbody>{inactiveFineTypes.map((row) => <tr key={row.id}><td>{row.code}</td><td>{row.description}</td><td>{formatRM(row.amountRm)}</td><td><FineTypeActiveButton id={row.id} code={row.code} active={row.active} /></td></tr>)}</tbody></table></div>
      </details>}
    </>;
  } else if (section === "inventory") {
    const [clamps, devices] = await Promise.all([inventoryDirectory(), deviceDirectory()]);
    const deviceById = new Map(devices.map((device) => [device.id, device]));
    const healthLabel = { ONLINE: "Online", OFFLINE: "Offline", NEVER: "Never connected" } as const;
    content = <>
      <p className="section-note">Officers can deploy any AVAILABLE clamp without an open deployment. Device IDs can be changed only while a clamp is not deployed.</p>
      <h2>Add clamp</h2>
      <NewClampForm />
      <h2>Clamps</h2>
      {clamps.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Clamp ID</th><th>Status</th><th>Device ID</th><th>Availability</th><th>Driver QR</th><th>Device</th></tr></thead><tbody>{clamps.map((row) => <tr key={row.id}><td className="code-cell"><Link className="record-link" href={`/admin/clamps/${row.id}`}>{row.clampCode}</Link></td><td><span className="status-pill">{row.status.replaceAll("_", " ")}</span></td><td><ClampDeviceForm id={row.id} clampCode={row.clampCode} deviceId={row.deviceId} locked={row.status === "LOCKED" || row.status === "PAID_AWAITING_REMOVAL"} /></td><td>{row.status === "AVAILABLE" && !row.hasOpenDeployment ? "Ready to deploy" : row.hasOpenDeployment ? "Open deployment" : row.status === "RELEASED" ? "Return to service first" : "Deployed"}</td><td><Link className="small-action" href={`/admin/clamps/${row.id}/qr`}>View / print QR</Link></td><td>{deviceById.get(row.id) ? <Link className="small-action" href={`/admin/clamps/${row.id}/device`}>{healthLabel[deviceById.get(row.id)!.health]}{deviceById.get(row.id)!.secretSetAt ? "" : " · no secret"}</Link> : <span>—</span>}</td></tr>)}</tbody></table></div> : <EmptyTable columns={["Clamp ID", "Status", "Device ID", "Availability", "Driver QR", "Device"]} message="No clamps in the inventory yet." />}
      <p className="section-note">Device status: Online when the clamp has reported within 3 minutes (heartbeat every 60 s). Open Device to issue or rotate its signing secret.</p>
    </>;
  } else if (section === "staff") {
    const directory = await staffDirectory();
    const staffRows = officersOnly ? directory.staff.filter((row) => row.role === "OFFICER") : directory.staff;
    content = <>
      {officersOnly ? <p className="section-note">Officer accounts only. New sign-ups waiting for approval are listed under <Link className="record-link" href="/admin/management/staff">Users</Link>.</p> : <>
      <h2>Waiting for approval</h2>
      {directory.pending.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Email</th><th>Name</th><th>Email confirmed</th><th>Signed up</th><th>Action</th></tr></thead><tbody>{directory.pending.map((row) => <tr key={row.userId}><td>{row.email}</td><td>{row.fullName || "—"}</td><td>{row.emailConfirmed ? "Yes" : "No"}</td><td>{row.createdAt ? formatDateTime(row.createdAt) : "—"}</td><td>{row.emailConfirmed ? <div className="staff-actions"><StaffActionButton action={approveStaffAction.bind(null, row.userId, "OFFICER")} label="Approve as Officer" /><StaffActionButton action={approveStaffAction.bind(null, row.userId, "ADMIN")} label="Approve as Admin" variant="secondary" /></div> : <span>Email not confirmed</span>}</td></tr>)}</tbody></table></div> : <EmptyTable columns={["Email", "Name", "Email confirmed", "Signed up", "Action"]} message="No accounts are waiting for approval." />}
      </>}
      <h2>{officersOnly ? "Current officers" : "Current staff"}</h2>
      {staffRows.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Email</th><th>Name</th><th>Role</th><th>Action</th></tr></thead><tbody>{staffRows.map((row) => <tr key={row.userId}><td>{row.email}</td><td>{row.fullName || "—"}</td><td>{row.role}</td><td>{row.userId === officer.id ? <span>This is you</span> : <div className="staff-actions"><StaffActionButton action={approveStaffAction.bind(null, row.userId, row.role === "ADMIN" ? "OFFICER" : "ADMIN")} label={row.role === "ADMIN" ? "Change to Officer" : "Change to Admin"} variant="secondary" /><StaffActionButton action={revokeStaffAction.bind(null, row.userId)} label="Revoke access" variant="secondary" /></div>}</td></tr>)}</tbody></table></div> : <EmptyTable columns={["Email", "Name", "Role", "Action"]} message={officersOnly ? "No officer accounts found." : "No staff accounts found."} />}
    </>;
  } else {
    const snapshot = await settingsSnapshot(officer.id);
    content = <section className="settings-panel"><h2>Account</h2><dl><div><dt>Name</dt><dd>{snapshot.profile?.fullName || officer.fullName}</dd></div><div><dt>Email</dt><dd>{snapshot.profile?.email || officer.email}</dd></div><div><dt>Role</dt><dd>{snapshot.profile?.role || officer.role}</dd></div><div><dt>Data connection</dt><dd>{snapshot.mode === "local" ? "Local demo database" : "Supabase"}</dd></div><div><dt>Telegram notifications</dt><dd>{snapshot.telegramNotificationsEnabled ? "Enabled in settings" : "Disabled"}</dd></div></dl><div className="profile-forms"><div><h3>Edit name</h3><EditNameForm fullName={snapshot.profile?.fullName || officer.fullName} /></div><div><h3>Change password</h3><ChangePasswordForm email={officer.email} /></div></div>{officer.role === "ADMIN" ? <><h2>System settings</h2><SettingsForm telegramNotificationsEnabled={snapshot.telegramNotificationsEnabled} /></> : <p>Only an administrator can change system settings.</p>}<p>External services remain inactive until valid server-side configuration is provided.</p></section>;
  }

  return (
    <main className="admin-page">
      <StaffHeader officer={officer} />
      <AdminNavigation active={navKey} isAdmin={isAdmin} />
      <div className="admin-main">
        <AdminSubNavigation active={navKey} isAdmin={isAdmin} />
        <div className="admin-title-row directory-title-row"><div><p className="eyebrow">{eyebrowFor(section, isAdmin)}</p><h1>{title}</h1></div><div className="directory-controls">{(section === "clamps" || section === "inventory") && !isAdmin && <Link className="action-link" href="/admin/clamps/new">Deploy clamp</Link>}{section === "release" && <Link className="secondary-button" href="/admin/payments">View payments</Link>}{SEARCHABLE_SECTIONS.has(section) && <SearchForm section={section} value={q} status={query.status} sort={query.sort} />}</div></div>
        <section className="admin-section directory-section">{content}</section>
      </div>
    </main>
  );
}
