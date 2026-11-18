import "server-only";
import { decryptToken, hashToken } from "@/lib/crypto";
import { dataMode, read } from "@/lib/db/engine";
import { activeFineTypes, allFineTypes, clampInventory, clampQrToken, currentDeployment, deployableClamps, localStaffDirectory, paymentBySessionToken, publicProfile } from "@/lib/db/logic";
import { appUrl, formatDate } from "@/lib/format";
import { normaliseRegistration } from "@/lib/registration";
import { DEVICE_OFFLINE_MS } from "@/lib/types";
import type {
  ActivityRow,
  AlertRow,
  AlertStatus,
  AlertType,
  Clamp,
  ClampRow,
  ClampStatus,
  DatabaseShape,
  PageResult,
  Payment,
  PaymentMethod,
  PaymentRow,
  PaymentStatus,
  Profile,
  ReceiptView,
  StaffAccountRow,
  StaffDirectory,
  StaffRole,
  VehicleRecord,
  VehicleRow,
} from "@/lib/types";
import { paymentMethodLabel } from "@/lib/labels";
import { callStaffRpc, isMissingSupabaseRpc } from "@/lib/supabase/rpc";

function paginate<T>(rows: T[], pageValue: string | undefined, pageSize = 20): PageResult<T> {
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const requested = Number(pageValue || "1");
  const page = Number.isFinite(requested) ? Math.min(Math.max(Math.trunc(requested), 1), pages) : 1;
  const start = (page - 1) * pageSize;
  return { rows: rows.slice(start, start + pageSize), page, pages, total: rows.length };
}

function officerName(db: DatabaseShape, officerId: string | null | undefined) {
  if (!officerId) return null;
  return db.profiles.find((profile) => profile.id === officerId)?.fullName ?? "Unknown officer";
}

function userName(db: DatabaseShape, userId: string | null) {
  if (!userId) return "System";
  return db.profiles.find((profile) => profile.id === userId)?.fullName ?? "Unknown officer";
}

function clampRow(db: DatabaseShape, clamp: Clamp): ClampRow {
  const current = currentDeployment(db, clamp.id);
  return {
    id: clamp.id,
    clampCode: clamp.clampCode,
    status: clamp.status,
    vehicleRegistration: current.vehicle?.vehicleRegistration ?? null,
    fineAmount: current.vehicle?.fineAmount ?? null,
    deploymentDate: current.vehicle?.deploymentDate ?? null,
    officerName: officerName(db, current.vehicle?.officerId),
    paymentStatus: current.payment?.paymentStatus ?? null,
  };
}

function paymentRow(db: DatabaseShape, payment: Payment): PaymentRow | null {
  const clamp = db.clamps.find((item) => item.id === payment.clampId);
  const vehicle = db.vehicleRecords.find((item) => item.id === payment.vehicleRecordId);
  if (!clamp || !vehicle) return null;
  return {
    id: payment.id,
    paymentReference: payment.paymentReference,
    clampId: clamp.id,
    clampCode: clamp.clampCode,
    vehicleRegistration: vehicle.vehicleRegistration,
    amount: payment.amount,
    paymentMethod: payment.paymentMethod,
    paymentStatus: payment.paymentStatus,
    paidAt: payment.paidAt,
    simulated: payment.simulated,
    createdAt: payment.createdAt,
    stripeReference: payment.stripeReference ?? null,
  };
}

function alertRow(db: DatabaseShape, alert: DatabaseShape["tamperAlerts"][number]): AlertRow {
  const clamp = db.clamps.find((item) => item.id === alert.clampId);
  return {
    id: alert.id,
    clampId: alert.clampId,
    clampCode: clamp?.clampCode ?? "Unknown",
    alertType: alert.alertType,
    description: alert.description,
    detectedAt: alert.detectedAt,
    alertStatus: alert.alertStatus,
    source: alert.source,
  };
}

function activityRow(db: DatabaseShape, entry: DatabaseShape["activityLogs"][number]): ActivityRow {
  const clamp = entry.clampId ? db.clamps.find((item) => item.id === entry.clampId) : null;
  return {
    id: entry.id,
    userName: userName(db, entry.userId),
    action: entry.action,
    description: entry.description,
    createdAt: entry.createdAt,
    clampCode: clamp?.clampCode ?? null,
  };
}

function searchable(value: string | null | undefined, query: string) {
  if (!query) return true;
  return (value || "").toLowerCase().includes(query.toLowerCase());
}

export async function dashboardData() {
  return read((db) => {
    const recentVehicles = [...db.vehicleRecords].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5);
    return {
      total: db.clamps.length,
      available: db.clamps.filter((clamp) => clamp.status === "AVAILABLE").length,
      locked: db.clamps.filter((clamp) => clamp.status === "LOCKED").length,
      pendingPayments: db.payments.filter((payment) => payment.paymentStatus === "PENDING").length,
      completedPayments: db.payments.filter((payment) => payment.paymentStatus === "PAID").length,
      activeAlerts: db.tamperAlerts.filter((alert) => alert.alertStatus === "OPEN").length,
      deployments: recentVehicles.map((vehicle) => {
        const clamp = db.clamps.find((item) => item.id === vehicle.clampId);
        return {
          id: vehicle.id,
          clampId: vehicle.clampId,
          clampCode: clamp?.clampCode ?? "Unknown",
          registration: vehicle.vehicleRegistration,
          status: clamp?.status ?? "AVAILABLE",
          amount: vehicle.fineAmount,
          deploymentDate: vehicle.deploymentDate,
        };
      }),
      payments: [...db.payments]
        .sort((a, b) => (b.paidAt || b.createdAt).localeCompare(a.paidAt || a.createdAt))
        .slice(0, 5)
        .map((payment) => paymentRow(db, payment))
        .filter((row): row is PaymentRow => Boolean(row)),
      alerts: [...db.tamperAlerts].sort((a, b) => b.detectedAt.localeCompare(a.detectedAt)).slice(0, 5).map((alert) => alertRow(db, alert)),
      activity: [...db.activityLogs].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 6).map((entry) => activityRow(db, entry)),
    };
  });
}

export async function clampDirectory(params: { q?: string; status?: string; sort?: string; page?: string }) {
  return read((db) => {
    let rows = db.clamps.map((clamp) => clampRow(db, clamp));
    const status = params.status as ClampStatus | "ALL" | undefined;
    if (status && status !== "ALL") rows = rows.filter((row) => row.status === status);
    const query = params.q?.trim() || "";
    const plateQuery = normaliseRegistration(query);
    if (query) {
      rows = rows.filter((row) => searchable(row.clampCode, query) || searchable(row.vehicleRegistration, query) || (plateQuery && normaliseRegistration(row.vehicleRegistration || "").includes(plateQuery)));
    }
    const sort = params.sort || "deployed_desc";
    rows.sort((a, b) => {
      if (sort === "code_asc") return a.clampCode.localeCompare(b.clampCode);
      if (sort === "amount_desc") return (b.fineAmount || 0) - (a.fineAmount || 0);
      const left = a.deploymentDate || "";
      const right = b.deploymentDate || "";
      return sort === "deployed_asc" ? left.localeCompare(right) : right.localeCompare(left);
    });
    return paginate(rows, params.page);
  });
}

/** Deployment form choices: AVAILABLE clamps without an open deployment, and active fine types. */
export async function deploymentOptions() {
  return read((db) => ({ clamps: deployableClamps(db), fineTypes: activeFineTypes(db) }));
}

/** ADMIN fine type management (Supabase RLS returns inactive rows to ADMIN only). */
export async function fineTypeDirectory() {
  return read((db) => allFineTypes(db));
}

/** ADMIN clamp inventory. */
export async function inventoryDirectory() {
  return read((db) => clampInventory(db));
}

/** ADMIN staff directory. Supabase mode uses the Migration 014 RPCs (the ADMIN check is in the database). */
export async function staffDirectory(): Promise<StaffDirectory> {
  if (dataMode() !== "supabase") return read((db) => localStaffDirectory(db));
  const [pending, staff] = await Promise.all([
    callStaffRpc<Record<string, unknown>[]>("list_pending_staff"),
    callStaffRpc<Record<string, unknown>[]>("list_staff_members"),
  ]);
  const toRow = (row: Record<string, unknown>, role: StaffRole | null, emailConfirmed: boolean): StaffAccountRow => ({
    userId: String(row.user_id),
    email: String(row.email ?? ""),
    fullName: row.full_name == null ? null : String(row.full_name),
    role,
    emailConfirmed,
    createdAt: String(row.created_at ?? ""),
  });
  return {
    pending: (pending ?? []).map((row) => toRow(row, null, row.email_confirmed === true)),
    staff: (staff ?? []).map((row) => toRow(row, row.role === "ADMIN" ? "ADMIN" : "OFFICER", true)),
  };
}

export async function clampDetail(id: string) {
  const detail = await read((db) => {
    const clamp = db.clamps.find((item) => item.id === id);
    if (!clamp) return null;
    const current = currentDeployment(db, clamp.id);
    const vehicles = db.vehicleRecords
      .filter((record) => record.clampId === clamp.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((record) => ({ ...record, officerName: officerName(db, record.officerId) || "Unknown officer" }));
    const payments = db.payments
      .filter((payment) => payment.clampId === clamp.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((payment) => paymentRow(db, payment))
      .filter((row): row is PaymentRow => Boolean(row));
    // The QR token never leaves the ADMIN QR page.
    const { qrTokenHash: _qrHash, qrTokenCiphertext: _qrCipher, ...publicClamp } = clamp;
    void _qrHash; void _qrCipher;
    return {
      clamp: publicClamp,
      releasedByName: officerName(db, clamp.releasedBy),
      vehicles,
      payments,
      alerts: db.tamperAlerts.filter((alert) => alert.clampId === clamp.id).sort((a, b) => b.detectedAt.localeCompare(a.detectedAt)).map((alert) => alertRow(db, alert)),
      activity: db.activityLogs.filter((entry) => entry.clampId === clamp.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((entry) => activityRow(db, entry)),
      currentVehicle: current.vehicle,
      currentPayment: current.payment
        ? {
            id: current.payment.id,
            status: current.payment.paymentStatus,
            amount: current.payment.amount,
            expiresAt: current.payment.expiresAt,
            reference: current.payment.paymentReference,
            simulated: current.payment.simulated,
          }
        : null,
    };
  });
  return detail;
}

/**
 * ADMIN only: the clamp's fixed driver QR URL for printing (Migration 017).
 * Supabase mode reads the ciphertext through admin_clamp_qr_ciphertext, which re-checks ADMIN.
 */
export async function clampQrUrl(id: string): Promise<{ url: string | null; unavailable: boolean }> {
  if (dataMode() === "supabase") {
    try {
      const ciphertext = await callStaffRpc<string | null>("admin_clamp_qr_ciphertext", { p_clamp_id: id });
      const token = ciphertext ? decryptToken(ciphertext) : null;
      return { url: token ? `${appUrl()}/pay/${token}` : null, unavailable: false };
    } catch (error) {
      if (!isMissingSupabaseRpc(error)) throw error;
      return { url: null, unavailable: true };
    }
  }
  const token = await read((db) => clampQrToken(db, id));
  return { url: token ? `${appUrl()}/pay/${token}` : null, unavailable: false };
}

export async function vehicleDirectory(params: { q?: string; status?: string; page?: string }) {
  return read((db) => {
    let rows: VehicleRow[] = db.vehicleRecords.map((record) => {
      const clamp = db.clamps.find((item) => item.id === record.clampId);
      const payment = db.payments.find((item) => item.vehicleRecordId === record.id);
      return {
        id: record.id,
        vehicleRegistration: record.vehicleRegistration,
        vehicleDetails: record.vehicleDetails,
        clampId: record.clampId,
        clampCode: clamp?.clampCode ?? "Unknown",
        fineDescription: record.fineDescription,
        fineAmount: record.fineAmount,
        deploymentDate: record.deploymentDate,
        paymentStatus: payment?.paymentStatus ?? null,
        clampStatus: clamp?.status ?? "AVAILABLE",
      };
    });
    if (params.status && params.status !== "ALL") rows = rows.filter((row) => row.clampStatus === params.status || row.paymentStatus === params.status);
    const query = params.q?.trim() || "";
    const plate = normaliseRegistration(query);
    if (query) rows = rows.filter((row) => searchable(row.vehicleRegistration, query) || searchable(row.clampCode, query) || (plate && normaliseRegistration(row.vehicleRegistration).includes(plate)));
    rows.sort((a, b) => b.deploymentDate.localeCompare(a.deploymentDate));
    return paginate(rows, params.page);
  });
}

export async function vehicleDetail(id: string) {
  return read((db) => {
    const vehicle = db.vehicleRecords.find((item) => item.id === id);
    if (!vehicle) return null;
    const clamp = db.clamps.find((item) => item.id === vehicle.clampId);
    const payment = db.payments.find((item) => item.vehicleRecordId === vehicle.id) ?? null;
    return {
      vehicle,
      officerName: officerName(db, vehicle.officerId),
      clamp,
      payment: payment ? paymentRow(db, payment) : null,
    };
  });
}

export async function paymentDirectory(params: { q?: string; status?: string; page?: string }) {
  return read((db) => {
    let rows = db.payments.map((payment) => paymentRow(db, payment)).filter((row): row is PaymentRow => Boolean(row));
    if (params.status && params.status !== "ALL") rows = rows.filter((row) => row.paymentStatus === params.status);
    const query = params.q?.trim() || "";
    const plate = normaliseRegistration(query);
    if (query) {
      rows = rows.filter((row) => searchable(row.paymentReference, query) || searchable(row.clampCode, query) || searchable(row.vehicleRegistration, query) || (plate && normaliseRegistration(row.vehicleRegistration).includes(plate)));
    }
    rows.sort((a, b) => (b.paidAt || b.createdAt).localeCompare(a.paidAt || a.createdAt));
    return paginate(rows, params.page);
  });
}

/** ADMIN: Stripe payments that were NOT applied and may need a refund (duplicates, mismatches). */
export async function refundReviewLogs() {
  return read((db) => db.activityLogs
    .filter((entry) => entry.action === "PAYMENT_DUPLICATE" || entry.action === "PAYMENT_MISMATCH")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 50)
    .map((entry) => activityRow(db, entry)));
}

/** Stage 11: paid fines whose clamp still needs an officer to remove it. */
export async function awaitingRemovalPayments() {
  return read((db) => db.payments
    .filter((payment) => payment.paymentStatus === "PAID" && db.clamps.find((clamp) => clamp.id === payment.clampId)?.status === "PAID_AWAITING_REMOVAL")
    .map((payment) => paymentRow(db, payment))
    .filter((row): row is PaymentRow => Boolean(row))
    .sort((a, b) => (a.paidAt || "").localeCompare(b.paidAt || "")));
}

export async function paymentDetail(id: string) {
  const detail = await read((db) => {
    const payment = db.payments.find((item) => item.id === id);
    if (!payment) return null;
    const row = paymentRow(db, payment);
    if (!row) return null;
    const vehicle = db.vehicleRecords.find((item) => item.id === payment.vehicleRecordId);
    const receiptToken = payment.receiptTokenCiphertext ? decryptToken(payment.receiptTokenCiphertext) : null;
    return {
      row,
      fineDescription: vehicle?.fineDescription ?? "",
      payerName: payment.payerName,
      payerPhone: payment.payerPhone,
      payerEmail: payment.payerEmail,
      expiresAt: payment.expiresAt,
      receiptPath: receiptToken && payment.paymentStatus === "PAID" ? `/receipt/${receiptToken}` : null,
    };
  });
  if (!detail || dataMode() !== "supabase") return detail;
  let payerRows: Record<string, unknown>[] | null = null;
  let receiptCiphertext: string | null = null;
  try {
    payerRows = await callStaffRpc<Record<string, unknown>[]>("payment_payer_details", { p_payment_id: id });
  } catch (error) {
    if (!isMissingSupabaseRpc(error) && !(error instanceof Error && error.message.includes("42501"))) {
      throw error;
    }
  }
  if (detail.row.paymentStatus === "PAID") {
    try {
      receiptCiphertext = await callStaffRpc<string | null>("admin_payment_receipt_ciphertext", { p_payment_id: id });
    } catch (error) {
      if (!isMissingSupabaseRpc(error)) throw error;
    }
  }
  const payer = payerRows?.[0];
  const receiptToken = receiptCiphertext ? decryptToken(receiptCiphertext) : null;
  return {
    ...detail,
    payerName: payer?.payer_name ? String(payer.payer_name) : null,
    payerPhone: payer?.payer_phone ? String(payer.payer_phone) : null,
    payerEmail: payer?.payer_email ? String(payer.payer_email) : null,
    receiptPath: receiptToken ? `/receipt/${receiptToken}` : null,
  };
}

export async function alertDirectory(params: { q?: string; status?: string; type?: string; page?: string }) {
  return read((db) => {
    let rows = db.tamperAlerts.map((alert) => alertRow(db, alert));
    if (params.status && params.status !== "ALL") rows = rows.filter((row) => row.alertStatus === params.status);
    if (params.type && params.type !== "ALL") rows = rows.filter((row) => row.alertType === params.type);
    const query = params.q?.trim() || "";
    if (query) rows = rows.filter((row) => searchable(row.clampCode, query) || searchable(row.description, query) || searchable(row.id, query));
    rows.sort((a, b) => b.detectedAt.localeCompare(a.detectedAt));
    return paginate(rows, params.page);
  });
}

export async function alertDetail(id: string) {
  return read((db) => {
    const alert = db.tamperAlerts.find((item) => item.id === id);
    if (!alert) return null;
    const clamp = db.clamps.find((item) => item.id === alert.clampId);
    return {
      alert,
      clampCode: clamp?.clampCode ?? "Unknown",
      clampId: alert.clampId,
      acknowledgedByName: officerName(db, alert.acknowledgedBy),
    };
  });
}

export async function releaseDirectory(params: { q?: string; status?: string; page?: string }) {
  return read((db) => {
    const status = params.status || "PAID_AWAITING_REMOVAL";
    let rows = db.clamps.filter((clamp) => clamp.status !== "AVAILABLE").map((clamp) => {
      const current = currentDeployment(db, clamp.id);
      return {
        id: clamp.id,
        clampCode: clamp.clampCode,
        vehicleRegistration: current.vehicle?.vehicleRegistration ?? "—",
        fineAmount: current.payment?.amount ?? current.vehicle?.fineAmount ?? 0,
        paymentStatus: current.payment?.paymentStatus ?? null,
        clampStatus: clamp.status,
        deploymentDate: current.vehicle?.deploymentDate ?? null,
        releasedAt: clamp.releasedAt,
      };
    });
    if (status !== "ALL") rows = rows.filter((row) => row.clampStatus === status);
    const query = params.q?.trim() || "";
    const plate = normaliseRegistration(query);
    if (query) rows = rows.filter((row) => searchable(row.clampCode, query) || searchable(row.vehicleRegistration, query) || (plate && normaliseRegistration(row.vehicleRegistration).includes(plate)));
    rows.sort((a, b) => (b.deploymentDate || "").localeCompare(a.deploymentDate || ""));
    return paginate(rows, params.page);
  });
}

export async function activityDirectory(params: { q?: string; action?: string; page?: string }) {
  return read((db) => {
    let rows = [...db.activityLogs].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((entry) => activityRow(db, entry));
    if (params.action && params.action !== "ALL") rows = rows.filter((row) => row.action === params.action);
    const query = params.q?.trim() || "";
    if (query) rows = rows.filter((row) => searchable(row.description, query) || searchable(row.userName, query) || searchable(row.clampCode, query));
    const actions = [...new Set(db.activityLogs.map((entry) => entry.action))].sort();
    return { ...paginate(rows, params.page, 30), actions };
  });
}

export async function officerById(id: string) {
  return read((db) => {
    const profile = db.profiles.find((item) => item.id === id);
    return profile ? publicProfile(profile) : null;
  });
}

export async function officerByEmail(email: string) {
  return read((db) => db.profiles.find((profile) => profile.email.toLowerCase() === email.toLowerCase()) ?? null);
}

export async function settingsSnapshot(officerId: string) {
  return read((db) => {
    const profile = db.profiles.find((item) => item.id === officerId);
    return {
      profile: profile ? publicProfile(profile) : null,
      telegramNotificationsEnabled: db.settings.telegramNotificationsEnabled,
      mode: dataMode(),
    };
  });
}

export type DriverSessionStatus = "ACTIVE" | "EXPIRED" | "PAID" | "INVALID";

export async function getDriverSessionStatus(sessionToken: string): Promise<DriverSessionStatus> {
  if (dataMode() !== "supabase") return "INVALID";
  const result = await callStaffRpc<string>("driver_session_status", { p_session_token: sessionToken });
  return result === "ACTIVE" || result === "EXPIRED" || result === "PAID" || result === "INVALID"
    ? result
    : "INVALID";
}

export async function driverContext(sessionToken: string, verifiedRegistration?: string) {
  if (dataMode() === "supabase") {
    if (!verifiedRegistration) return null;
    const rows = await callStaffRpc<Record<string, unknown>[]>("driver_session_context", {
      p_session_token: sessionToken, p_vehicle_registration: verifiedRegistration,
    });
    const row = rows?.[0];
    if (!row) return null;
    return {
      paymentId: String(row.payment_id), tokenHash: hashToken(sessionToken), clampStatus: row.clamp_status as ClampStatus,
      clampCode: String(row.clamp_code), vehicleRegistration: String(row.vehicle_registration),
      vehicleDetails: String(row.vehicle_details), fineDescription: String(row.fine_description), fineAmount: Number(row.fine_amount),
      deploymentDate: String(row.deployment_date), paymentStatus: row.payment_status as PaymentStatus,
      officerName: String(row.officer_name || "Officer"), payerName: null,
      payerPhone: null, payerEmail: null,
      paymentReference: String(row.payment_reference), paidAt: row.paid_at ? String(row.paid_at) : null,
      simulated: Boolean(row.simulated), expiresAt: String(row.expires_at),
    };
  }
  return read((db) => {
    const payment = paymentBySessionToken(db, sessionToken);
    if (!payment) return null;
    const clamp = db.clamps.find((item) => item.id === payment.clampId);
    const vehicle = db.vehicleRecords.find((item) => item.id === payment.vehicleRecordId);
    if (!clamp || !vehicle) return null;
    const officer = db.profiles.find((item) => item.id === vehicle.officerId);
    const isCurrent = currentDeployment(db, clamp.id).vehicle?.id === vehicle.id;
    return {
      paymentId: payment.id,
      tokenHash: payment.sessionTokenHash,
      clampStatus: isCurrent ? clamp.status : ("RELEASED" as ClampStatus),
      clampCode: clamp.clampCode,
      vehicleRegistration: vehicle.vehicleRegistration,
      vehicleDetails: vehicle.vehicleDetails,
      fineDescription: vehicle.fineDescription,
      fineAmount: payment.amount,
      deploymentDate: vehicle.deploymentDate,
      paymentStatus: payment.paymentStatus,
      officerName: officer?.fullName ?? "Officer",
      payerName: payment.payerName,
      payerPhone: payment.payerPhone,
      payerEmail: payment.payerEmail,
      paymentReference: payment.paymentReference,
      paidAt: payment.paidAt,
      simulated: payment.simulated,
      expiresAt: payment.expiresAt,
    };
  });
}

export async function receiptByToken(receiptToken: string): Promise<ReceiptView | null> {
  if (dataMode() === "supabase") {
    const rows = await callStaffRpc<Record<string, unknown>[]>("get_driver_receipt", { p_receipt_token: receiptToken });
    const row = rows?.[0];
    if (!row) return null;
    return {
      receiptNumber: String(row.receipt_number), paymentReference: String(row.payment_reference), clampCode: String(row.clamp_code),
      vehicleRegistration: String(row.vehicle_registration), fineDescription: String(row.fine_description), fineAmount: Number(row.fine_amount),
      paymentMethodLabel: paymentMethodLabel((row.payment_method as PaymentMethod | null) ?? null, Boolean(row.simulated), row.stripe_reference ? String(row.stripe_reference) : null), paidAt: String(row.paid_at),
      paymentStatus: "PAID", simulated: Boolean(row.simulated), payerName: null, stripeReference: row.stripe_reference ? String(row.stripe_reference) : null,
    };
  }
  return read((db) => {
    const payment = db.payments.find((item) => item.paymentStatus === "PAID" && item.receiptTokenHash === hashToken(receiptToken));
    if (!payment?.receiptNumber || !payment.paidAt) return null;
    const clamp = db.clamps.find((item) => item.id === payment.clampId);
    const vehicle = db.vehicleRecords.find((item) => item.id === payment.vehicleRecordId);
    if (!clamp || !vehicle) return null;
    return {
      receiptNumber: payment.receiptNumber,
      paymentReference: payment.paymentReference,
      clampCode: clamp.clampCode,
      vehicleRegistration: vehicle.vehicleRegistration,
      fineDescription: vehicle.fineDescription,
      fineAmount: payment.amount,
      paymentMethodLabel: paymentMethodLabel(payment.paymentMethod, payment.simulated, payment.stripeReference ?? null),
      stripeReference: payment.stripeReference ?? null,
      paidAt: payment.paidAt,
      paymentStatus: "PAID",
      simulated: payment.simulated,
      payerName: payment.payerName,
    };
  });
}

export function deploymentDateLabel(value: string | null) {
  return formatDate(value);
}

export type { ClampStatus, PaymentStatus, AlertStatus, AlertType, Profile, VehicleRecord };

export type DeviceHealth = "ONLINE" | "OFFLINE" | "NEVER";

/** A device is OFFLINE when it has not sent anything for 3 minutes (heartbeat is every 60 s). */
export function deviceHealth(lastSeenAt: string | null | undefined, now = Date.now()): DeviceHealth {
  if (!lastSeenAt) return "NEVER";
  return now - Date.parse(lastSeenAt) > DEVICE_OFFLINE_MS ? "OFFLINE" : "ONLINE";
}

/** Clamps that have a device ID, with their connection health, for the dashboard and inventory. */
export async function deviceDirectory() {
  return read((db) => db.clamps
    .filter((clamp) => clamp.deviceId)
    .map((clamp) => ({
      id: clamp.id, clampCode: clamp.clampCode, deviceId: clamp.deviceId!, status: clamp.status,
      lastSeenAt: clamp.lastSeenAt ?? null, rssi: clamp.deviceRssi ?? null, uptimeS: clamp.deviceUptimeS ?? null,
      lockState: clamp.deviceLockState ?? null, secretSetAt: clamp.deviceSecretSetAt ?? null,
      health: deviceHealth(clamp.lastSeenAt),
    }))
    .sort((a, b) => a.clampCode.localeCompare(b.clampCode)));
}

/** Driver assistance requests (stage 9), open first. */
export async function assistanceDirectory() {
  return read((db) => (db.assistanceRequests ?? [])
    .map((request) => {
      const clamp = db.clamps.find((item) => item.id === request.clampId);
      const vehicle = request.vehicleRecordId ? db.vehicleRecords.find((item) => item.id === request.vehicleRecordId) : null;
      return { ...request, clampCode: clamp?.clampCode ?? "Unknown", vehicleRegistration: vehicle?.vehicleRegistration ?? null, acknowledgedByName: officerName(db, request.acknowledgedBy) };
    })
    .sort((a, b) => (a.status === b.status ? b.requestedAt.localeCompare(a.requestedAt) : a.status === "OPEN" ? -1 : 1))
    .slice(0, 50));
}
