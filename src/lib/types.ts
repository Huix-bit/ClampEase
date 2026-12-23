export const CLAMP_STATUSES = ["AVAILABLE", "LOCKED", "PAID_AWAITING_REMOVAL", "RELEASED"] as const;
export const PAYMENT_STATUSES = ["PENDING", "PAID", "FAILED", "EXPIRED"] as const;
export const ALERT_TYPES = ["VIBRATION_DETECTED", "SUSPECTED_VANDALISM", "TAMPER_WIRE_DISCONNECTED", "UNAUTHORISED_UNLOCK"] as const;
export const DEVICE_EVENTS = ["BOOT", "HEARTBEAT", "LOCK", "UNLOCK", "TAMPER_VIBRATION", "ASSIST"] as const;
export const ALERT_STATUSES = ["OPEN", "ACKNOWLEDGED"] as const;
export const ALERT_SOURCES = ["HARDWARE", "SAMPLE"] as const;
export const PAYMENT_METHODS = ["SIMULATED", "FPX", "DUITNOW_QR", "CARD"] as const;
export const STAFF_ROLES = ["ADMIN", "OFFICER"] as const;

export type ClampStatus = (typeof CLAMP_STATUSES)[number];
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
export type AlertType = (typeof ALERT_TYPES)[number];
export type AlertStatus = (typeof ALERT_STATUSES)[number];
export type AlertSource = (typeof ALERT_SOURCES)[number];
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export type StaffRole = (typeof STAFF_ROLES)[number];

export interface Profile {
  id: string;
  fullName: string;
  email: string;
  role: StaffRole;
  passwordHash?: string;
  notifyTelegram: boolean;
  createdAt: string;
  updatedAt: string;
  /** Local demo mode only: set when an ADMIN revokes staff access. */
  revokedAt?: string | null;
  /** Local demo mode only: sessions issued before this instant are rejected. */
  passwordChangedAt?: string | null;
}

/** Local demo mode only: a signed-up account waiting for ADMIN approval. */
export interface PendingStaffAccount {
  id: string;
  fullName: string;
  email: string;
  passwordHash: string;
  emailConfirmed: boolean;
  createdAt: string;
}

/** One row in the ADMIN staff directory (pending accounts have no role). */
export interface StaffAccountRow {
  userId: string;
  email: string;
  fullName: string | null;
  role: StaffRole | null;
  emailConfirmed: boolean;
  createdAt: string;
}

export interface StaffDirectory {
  pending: StaffAccountRow[];
  staff: StaffAccountRow[];
}

export interface Clamp {
  id: string;
  clampCode: string;
  status: ClampStatus;
  deviceId: string | null;
  releasedBy: string | null;
  releasedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Local demo mode: fixed driver QR token (Migration 017); never loaded from Supabase. */
  qrTokenHash?: string | null;
  qrTokenCiphertext?: string | null;
  /** Device telemetry (Migration 018). Absent on older local stores. */
  lastSeenAt?: string | null;
  deviceBootedAt?: string | null;
  deviceRssi?: number | null;
  deviceUptimeS?: number | null;
  deviceLockState?: "LOCKED" | "UNLOCKED" | null;
  deviceLockChangedAt?: string | null;
  deviceSecretSetAt?: string | null;
}

/** A device is offline when it has not been heard from for this long. */
export const DEVICE_OFFLINE_MS = 3 * 60 * 1000;

export type DeviceEvent = (typeof DEVICE_EVENTS)[number];
export type DeviceIngestStatus = "ACCEPTED" | "DEDUPED" | "UNAUTHORIZED" | "STALE" | "REPLAY" | "INVALID";

/** What the server needs to send one Telegram message for an alert-worthy device event. */
export interface DeviceNotification {
  kind: "VIBRATION_DETECTED" | "UNAUTHORISED_UNLOCK" | "ASSIST";
  clampCode: string;
  clampStatus: string;
  deployment: {
    plate: string;
    vehicleDetails: string;
    fineDescription: string;
    fineAmount: number;
    /** Migration 021; null for deployments recorded before it. */
    parkingNo: string | null;
    vehicleBrand: string | null;
    vehicleModel: string | null;
    vehicleColour: string | null;
  } | null;
  occurredAt: string;
  telegramEnabled: boolean;
}

export interface DeviceIngestResult {
  status: DeviceIngestStatus;
  notify: DeviceNotification | null;
}

/**
 * Driver "Seek for Help" (Migration 024 request_driver_assistance). Only the status
 * reaches the driver; `notify` is for the officer Telegram message on the server.
 */
export type DriverAssistStatus = "ACCEPTED" | "DEDUPED" | "RATE_LIMITED" | "UNAVAILABLE" | "INVALID";
export interface DriverAssistResult {
  status: DriverAssistStatus;
  notify: DeviceNotification | null;
}

export interface AssistanceRequest {
  id: string;
  clampId: string;
  vehicleRecordId: string | null;
  status: "OPEN" | "ACKNOWLEDGED";
  requestedAt: string;
  acknowledgedBy: string | null;
  acknowledgedAt: string | null;
}

/** Local demo mode: device secrets are app-encrypted with AUTH_SECRET. */
export interface LocalDeviceCredential {
  secretCiphertext: string;
  rotatedAt: string;
}

/** Local demo mode: failed driver plate attempts per client key (Migration 017). */
export interface DriverAttemptLimit {
  failedAttempts: number;
  windowStartedAt: string | null;
  lockedUntil: string | null;
  lockLevel: number;
  lastFailedAt: string | null;
}

export type DriverOutcome = "MATCH" | "NO_MATCH" | "LOCKED";

export interface VehicleRecord {
  id: string;
  clampId: string;
  vehicleRegistration: string;
  vehicleRegistrationNormalized: string;
  vehicleDetails: string;
  /** Structured vehicle details (Migration 021); null or absent for older deployments. */
  parkingNo?: string | null;
  vehicleBrand?: string | null;
  vehicleModel?: string | null;
  vehicleColour?: string | null;
  fineDescription: string;
  fineAmount: number;
  deploymentDate: string;
  officerId: string;
  /** Fine type chosen at deployment (Migration 016); null for older deployments. */
  fineTypeId?: string | null;
  /** When the device reported LOCK during this deployment (Migration 018). */
  deviceLockedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** ADMIN-maintained offence catalogue. Deployments copy description and amount. */
export interface FineType {
  id: string;
  code: string;
  description: string;
  amountRm: number;
  active: boolean;
  isSample: boolean;
  createdAt: string;
  updatedAt: string;
}

/** An AVAILABLE inventory clamp with no open deployment, offered to an OFFICER. */
export interface DeployableClamp {
  id: string;
  clampCode: string;
  deviceId: string | null;
}

export interface ClampInventoryRow {
  id: string;
  clampCode: string;
  status: ClampStatus;
  deviceId: string | null;
  hasOpenDeployment: boolean;
  createdAt: string;
}

export interface Payment {
  id: string;
  clampId: string;
  vehicleRecordId: string;
  paymentReference: string;
  sessionTokenHash: string;
  tokenCiphertext: string;
  receiptNumber: string | null;
  receiptTokenHash: string | null;
  receiptTokenCiphertext: string | null;
  amount: number;
  paymentStatus: PaymentStatus;
  paymentMethod: PaymentMethod | null;
  payerName: string | null;
  payerPhone: string | null;
  payerEmail: string | null;
  simulated: boolean;
  failedAttempts: number;
  lockedUntil: string | null;
  /**
   * Escalation level for repeated failed driver verification. Mirrors
   * `payments.verification_lock_level`; absent on records created before it
   * existed and treated as 0.
   */
  verificationLockLevel?: number;
  expiresAt: string;
  paidAt: string | null;
  createdAt: string;
  /** Stripe Checkout (Migration 019). Session fields exist in local demo mode only. */
  stripeCheckoutSessionId?: string | null;
  stripeCheckoutUrl?: string | null;
  stripeCheckoutExpiresAt?: string | null;
  stripeCheckoutStatus?: "OPEN" | "PROCESSING" | null;
  stripeReference?: string | null;
}

/** What the driver return page polls (driver_checkout_state). */
export type CheckoutState = "PAID" | "FAILED" | "PROCESSING" | "PENDING" | "EXPIRED" | "INVALID";

/** Outcome of applying one Stripe webhook event (apply_stripe_event). */
export type StripeEventOutcome = "DUPLICATE" | "IGNORED" | "UNKNOWN_PAYMENT" | "STALE_SESSION" | "DUPLICATE_PAYMENT" | "EXPIRED" | "FAILED" | "ALREADY_PAID" | "PROCESSING" | "MISMATCH" | "PAID";

export interface StripeEventInput {
  eventId: string;
  eventType: string;
  checkoutSessionId: string | null;
  paymentId: string | null;
  sessionPaymentStatus: string | null;
  amountTotal: number | null;
  currency: string | null;
  paymentIntent: string | null;
  paymentMethod: "CARD" | "FPX" | null;
  receiptTokenHash: string;
  receiptTokenCiphertext: string;
}

export interface TamperAlert {
  id: string;
  clampId: string;
  alertType: AlertType;
  description: string;
  alertStatus: AlertStatus;
  source: AlertSource;
  telegramNotified: boolean;
  telegramError: string | null;
  detectedAt: string;
  acknowledgedBy: string | null;
  acknowledgedAt: string | null;
}

export interface ActivityLog {
  id: string;
  userId: string | null;
  clampId: string | null;
  action: string;
  description: string;
  createdAt: string;
}

export interface SystemSettings {
  telegramNotificationsEnabled: boolean;
}

export interface DatabaseShape {
  profiles: Profile[];
  clamps: Clamp[];
  vehicleRecords: VehicleRecord[];
  payments: Payment[];
  tamperAlerts: TamperAlert[];
  activityLogs: ActivityLog[];
  settings: SystemSettings;
  pendingStaff?: PendingStaffAccount[];
  /** Absent in local stores created before fine types; filled with the samples on load. */
  fineTypes?: FineType[];
  driverAttempts?: Record<string, DriverAttemptLimit>;
  assistanceRequests?: AssistanceRequest[];
  /** Local demo mode: driver "Seek for Help" requests per client key in the current window. */
  driverAssistLimits?: Record<string, { requests: number; windowStartedAt: string }>;
  deviceCredentials?: Record<string, LocalDeviceCredential>;
  /** Local demo mode: "<clampId>:<nonce>" -> received at. */
  deviceNonces?: Record<string, string>;
  /** Local demo mode: processed Stripe event ids -> outcome. */
  stripeEvents?: Record<string, string>;
}

export type PublicOfficer = Omit<Profile, "passwordHash">;

export interface ActionState {
  error?: string;
  notice?: string;
}

export interface ClampRow {
  id: string;
  clampCode: string;
  status: ClampStatus;
  vehicleRegistration: string | null;
  fineAmount: number | null;
  deploymentDate: string | null;
  officerName: string | null;
  paymentStatus: PaymentStatus | null;
}

export interface VehicleRow {
  id: string;
  vehicleRegistration: string;
  vehicleDetails: string;
  clampId: string;
  clampCode: string;
  fineDescription: string;
  fineAmount: number;
  deploymentDate: string;
  paymentStatus: PaymentStatus | null;
  clampStatus: ClampStatus;
  /** The clamp's status while this record is its presented deployment, else RELEASED. */
  deploymentStatus: ClampStatus;
}

export interface PaymentRow {
  id: string;
  paymentReference: string;
  clampId: string;
  clampCode: string;
  vehicleRegistration: string;
  amount: number;
  paymentMethod: PaymentMethod | null;
  paymentStatus: PaymentStatus;
  paidAt: string | null;
  simulated: boolean;
  createdAt: string;
  stripeReference: string | null;
}

export interface AlertRow {
  id: string;
  clampId: string;
  clampCode: string;
  alertType: AlertType;
  description: string;
  detectedAt: string;
  alertStatus: AlertStatus;
  source: AlertSource;
}

export interface ActivityRow {
  id: string;
  userName: string;
  action: string;
  description: string;
  createdAt: string;
  clampCode: string | null;
}

export interface ReceiptView {
  receiptNumber: string;
  paymentReference: string;
  clampCode: string;
  vehicleRegistration: string;
  fineDescription: string;
  fineAmount: number;
  paymentMethodLabel: string;
  paidAt: string;
  paymentStatus: "PAID";
  simulated: boolean;
  payerName: string | null;
  stripeReference: string | null;
}

export interface PageResult<T> {
  rows: T[];
  page: number;
  pages: number;
  total: number;
}
