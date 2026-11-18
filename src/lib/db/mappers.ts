import type { ActivityLog, AssistanceRequest, Clamp, DatabaseShape, FineType, Payment, Profile, SystemSettings, TamperAlert, VehicleRecord } from "@/lib/types";

type Row = Record<string, unknown>;

function text(value: unknown) {
  return value == null ? null : String(value);
}

function numberValue(value: unknown) {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) / 100 : 0;
}

export function profileFromRow(row: Row): Profile {
  return {
    id: String(row.id),
    fullName: String(row.full_name),
    email: String(row.email),
    role: row.role === "ADMIN" ? "ADMIN" : "OFFICER",
    notifyTelegram: Boolean(row.notify_telegram),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function profileToRow(profile: Profile) {
  return {
    id: profile.id,
    full_name: profile.fullName,
    email: profile.email,
    role: profile.role,
    notify_telegram: profile.notifyTelegram,
    created_at: profile.createdAt,
    updated_at: profile.updatedAt,
  };
}

export function clampFromRow(row: Row): Clamp {
  return {
    id: String(row.id),
    clampCode: String(row.clamp_code),
    status: row.status as Clamp["status"],
    deviceId: text(row.device_id),
    releasedBy: text(row.released_by),
    releasedAt: text(row.released_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    lastSeenAt: text(row.last_seen_at),
    deviceBootedAt: text(row.device_booted_at),
    deviceRssi: row.device_rssi == null ? null : Number(row.device_rssi),
    deviceUptimeS: row.device_uptime_s == null ? null : Number(row.device_uptime_s),
    deviceLockState: row.device_lock_state === "LOCKED" || row.device_lock_state === "UNLOCKED" ? row.device_lock_state : null,
    deviceLockChangedAt: text(row.device_lock_changed_at),
    deviceSecretSetAt: text(row.device_secret_set_at),
  };
}

export function assistanceFromRow(row: Row): AssistanceRequest {
  return {
    id: String(row.id),
    clampId: String(row.clamp_id),
    vehicleRecordId: text(row.vehicle_record_id),
    status: row.status === "ACKNOWLEDGED" ? "ACKNOWLEDGED" : "OPEN",
    requestedAt: String(row.requested_at),
    acknowledgedBy: text(row.acknowledged_by),
    acknowledgedAt: text(row.acknowledged_at),
  };
}

export function clampToRow(clamp: Clamp) {
  return {
    id: clamp.id,
    clamp_code: clamp.clampCode,
    status: clamp.status,
    device_id: clamp.deviceId,
    released_by: clamp.releasedBy,
    released_at: clamp.releasedAt,
    created_at: clamp.createdAt,
    updated_at: clamp.updatedAt,
  };
}

export function vehicleFromRow(row: Row): VehicleRecord {
  return {
    id: String(row.id),
    clampId: String(row.clamp_id),
    vehicleRegistration: String(row.vehicle_registration),
    vehicleRegistrationNormalized: String(row.vehicle_registration_normalized),
    vehicleDetails: String(row.vehicle_details ?? ""),
    fineDescription: String(row.fine_description),
    fineAmount: numberValue(row.fine_amount),
    deploymentDate: String(row.deployment_date).slice(0, 10),
    officerId: String(row.officer_id),
    fineTypeId: text(row.fine_type_id),
    deviceLockedAt: text(row.device_locked_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function fineTypeFromRow(row: Row): FineType {
  return {
    id: String(row.id),
    code: String(row.code),
    description: String(row.description),
    amountRm: numberValue(row.amount_rm),
    active: Boolean(row.active),
    isSample: Boolean(row.is_sample),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function vehicleToRow(record: VehicleRecord) {
  return {
    id: record.id,
    clamp_id: record.clampId,
    vehicle_registration: record.vehicleRegistration,
    vehicle_registration_normalized: record.vehicleRegistrationNormalized,
    vehicle_details: record.vehicleDetails,
    fine_description: record.fineDescription,
    fine_amount: record.fineAmount,
    deployment_date: record.deploymentDate,
    officer_id: record.officerId,
    fine_type_id: record.fineTypeId ?? null,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
  };
}

export function paymentFromRow(row: Row): Payment {
  return {
    id: String(row.id),
    clampId: String(row.clamp_id),
    vehicleRecordId: String(row.vehicle_record_id),
    paymentReference: String(row.payment_reference),
    sessionTokenHash: String(row.session_token_hash),
    tokenCiphertext: String(row.token_ciphertext),
    receiptNumber: text(row.receipt_number),
    receiptTokenHash: text(row.receipt_token_hash),
    receiptTokenCiphertext: text(row.receipt_token_ciphertext),
    amount: numberValue(row.amount),
    paymentStatus: row.payment_status as Payment["paymentStatus"],
    paymentMethod: (row.payment_method as Payment["paymentMethod"]) ?? null,
    payerName: text(row.payer_name),
    payerPhone: text(row.payer_phone),
    payerEmail: text(row.payer_email),
    simulated: Boolean(row.simulated),
    failedAttempts: Number(row.failed_attempts ?? 0),
    lockedUntil: text(row.locked_until),
    verificationLockLevel: Number(row.verification_lock_level ?? 0),
    expiresAt: String(row.expires_at),
    paidAt: text(row.paid_at),
    createdAt: String(row.created_at),
    stripeReference: text(row.stripe_reference),
  };
}

export function paymentToRow(payment: Payment) {
  return {
    id: payment.id,
    clamp_id: payment.clampId,
    vehicle_record_id: payment.vehicleRecordId,
    payment_reference: payment.paymentReference,
    session_token_hash: payment.sessionTokenHash,
    token_ciphertext: payment.tokenCiphertext,
    receipt_number: payment.receiptNumber,
    receipt_token_hash: payment.receiptTokenHash,
    receipt_token_ciphertext: payment.receiptTokenCiphertext,
    amount: payment.amount,
    payment_status: payment.paymentStatus,
    payment_method: payment.paymentMethod,
    payer_name: payment.payerName,
    payer_phone: payment.payerPhone,
    payer_email: payment.payerEmail,
    simulated: payment.simulated,
    failed_attempts: payment.failedAttempts,
    locked_until: payment.lockedUntil,
    verification_lock_level: payment.verificationLockLevel ?? 0,
    expires_at: payment.expiresAt,
    paid_at: payment.paidAt,
    created_at: payment.createdAt,
  };
}

export function alertFromRow(row: Row): TamperAlert {
  return {
    id: String(row.id),
    clampId: String(row.clamp_id),
    alertType: row.alert_type as TamperAlert["alertType"],
    description: String(row.description),
    alertStatus: row.alert_status as TamperAlert["alertStatus"],
    source: row.source === "SAMPLE" ? "SAMPLE" : "HARDWARE",
    telegramNotified: Boolean(row.telegram_notified),
    telegramError: text(row.telegram_error),
    detectedAt: String(row.detected_at),
    acknowledgedBy: text(row.acknowledged_by),
    acknowledgedAt: text(row.acknowledged_at),
  };
}

export function alertToRow(alert: TamperAlert) {
  return {
    id: alert.id,
    clamp_id: alert.clampId,
    alert_type: alert.alertType,
    description: alert.description,
    alert_status: alert.alertStatus,
    source: alert.source,
    telegram_notified: alert.telegramNotified,
    telegram_error: alert.telegramError,
    detected_at: alert.detectedAt,
    acknowledged_by: alert.acknowledgedBy,
    acknowledged_at: alert.acknowledgedAt,
  };
}

export function logFromRow(row: Row): ActivityLog {
  return {
    id: String(row.id),
    userId: text(row.user_id),
    clampId: text(row.clamp_id),
    action: String(row.action),
    description: String(row.description),
    createdAt: String(row.created_at),
  };
}

export function logToRow(entry: ActivityLog) {
  return {
    id: entry.id,
    user_id: entry.userId,
    clamp_id: entry.clampId,
    action: entry.action,
    description: entry.description,
    created_at: entry.createdAt,
  };
}

export function settingsFromRow(row: Row | null): SystemSettings {
  if (!row) return { telegramNotificationsEnabled: true };
  return { telegramNotificationsEnabled: Boolean(row.telegram_notifications_enabled) };
}

export function emptyDatabase(): DatabaseShape {
  return {
    profiles: [],
    clamps: [],
    vehicleRecords: [],
    payments: [],
    tamperAlerts: [],
    activityLogs: [],
    settings: { telegramNotificationsEnabled: true },
  };
}
