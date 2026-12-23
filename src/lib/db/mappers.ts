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

export function vehicleFromRow(row: Row): VehicleRecord {
  return {
    id: String(row.id),
    clampId: String(row.clamp_id),
    vehicleRegistration: String(row.vehicle_registration),
    vehicleRegistrationNormalized: String(row.vehicle_registration_normalized),
    vehicleDetails: String(row.vehicle_details ?? ""),
    parkingNo: text(row.parking_no),
    vehicleBrand: text(row.vehicle_brand),
    vehicleModel: text(row.vehicle_model),
    vehicleColour: text(row.vehicle_colour),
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
