import { randomUUID } from "crypto";
import { decryptToken, encryptToken, hashToken, newToken, sameValue } from "@/lib/crypto";
import { OpError } from "@/lib/errors";
import { money } from "@/lib/format";
import { alertTypeLabel } from "@/lib/labels";
import { cleanText, displayRegistration, isEmail, isPhone, normalisePhone, normaliseRegistration } from "@/lib/registration";
import type { AlertType, DatabaseShape, Payment, Profile, StaffAccountRow, StaffDirectory, StaffRole, VehicleRecord } from "@/lib/types";

const SESSION_DAYS = 14;
const MAX_FAILURES = 5;
const MAX_LOCKOUT_LEVEL = 8;
const BASE_LOCKOUT_MS = 15 * 60 * 1000;
const MAX_LOCKOUT_MS = 24 * 60 * 60 * 1000;

/**
 * Mirrors `clampease_private.driver_lockout_interval` in the database migrations:
 * 15m, 30m, 1h, 2h, 4h, 8h, 16h, 24h. Level is retained for the life of the
 * payment session so repeated attempts keep escalating instead of resetting.
 */
function lockoutMs(level: number) {
  const bounded = Math.min(Math.max(level, 1), MAX_LOCKOUT_LEVEL);
  return Math.min(BASE_LOCKOUT_MS * 2 ** (bounded - 1), MAX_LOCKOUT_MS);
}

function lockoutLabel(ms: number) {
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  return hours === 1 ? "1 hour" : `${hours} hours`;
}

export interface RegisterInput {
  clampCode: string;
  vehicleRegistration: string;
  vehicleDetails: string;
  fineDescription: string;
  fineAmount: number;
  deploymentDate: string;
  officerId: string;
  deviceId?: string;
}

export interface DeploymentPatch {
  vehicleRegistration: string;
  vehicleDetails: string;
  fineDescription: string;
  fineAmount: number;
  deploymentDate: string;
  officerId: string;
}

function at(now?: Date) {
  return (now ?? new Date()).toISOString();
}

function addLog(db: DatabaseShape, userId: string | null, clampId: string | null, action: string, description: string, now?: Date) {
  db.activityLogs.push({
    id: randomUUID(),
    userId,
    clampId,
    action,
    description,
    createdAt: at(now),
  });
}

export function latestVehicle(db: DatabaseShape, clampId: string) {
  return db.vehicleRecords
    .filter((record) => record.clampId === clampId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
}

export function paymentForVehicle(db: DatabaseShape, vehicleId: string) {
  return db.payments
    .filter((payment) => payment.vehicleRecordId === vehicleId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
}

export function currentDeployment(db: DatabaseShape, clampId: string) {
  const vehicle = latestVehicle(db, clampId);
  const payment = vehicle ? paymentForVehicle(db, vehicle.id) : null;
  return { vehicle, payment };
}

function officerOrThrow(db: DatabaseShape, officerId: string) {
  const officer = db.profiles.find((profile) => profile.id === officerId);
  if (!officer) throw new OpError("Select the officer responsible for this deployment.");
  return officer;
}

function validateDeployment(db: DatabaseShape, input: DeploymentPatch) {
  const registration = displayRegistration(input.vehicleRegistration);
  const normalized = normaliseRegistration(registration);
  if (normalized.length < 2 || normalized.length > 12) {
    throw new OpError("Enter a valid vehicle registration number.");
  }
  const details = cleanText(input.vehicleDetails);
  if (details.length > 240) throw new OpError("Vehicle details must be 240 characters or fewer.");
  const description = cleanText(input.fineDescription);
  if (description.length < 5 || description.length > 400) {
    throw new OpError("Enter a fine description between 5 and 400 characters.");
  }
  const amount = money(input.fineAmount);
  if (!Number.isFinite(amount) || amount < 0 || amount > 100000) {
    throw new OpError("Enter a fine amount from RM 0.00 up to RM 100,000.00.");
  }
  const deploymentDate = new Date(`${input.deploymentDate}T00:00:00.000Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(input.deploymentDate) ||
    Number.isNaN(deploymentDate.getTime()) ||
    deploymentDate.toISOString().slice(0, 10) !== input.deploymentDate
  ) {
    throw new OpError("Enter a valid deployment date.");
  }
  officerOrThrow(db, input.officerId);
  if (!details) throw new OpError("Enter vehicle details.");
  return { registration, normalized, details, description, amount };
}

function klYear(now: Date) {
  return Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric" }).format(now));
}

function nextCode(existing: string[], prefix: string) {
  const numbers = existing.map((value) => (value.startsWith(prefix) ? Number(value.slice(prefix.length)) : 0));
  const next = Math.max(0, ...numbers) + 1;
  return `${prefix}${String(next).padStart(4, "0")}`;
}

function createSession(db: DatabaseShape, clampId: string, vehicleId: string, amount: number, now: Date) {
  const token = newToken();
  const year = klYear(now);
  const payment: Payment = {
    id: randomUUID(),
    clampId,
    vehicleRecordId: vehicleId,
    paymentReference: nextCode(db.payments.map((item) => item.paymentReference), `PAY-${year}-`),
    sessionTokenHash: hashToken(token),
    tokenCiphertext: encryptToken(token),
    receiptNumber: null,
    receiptTokenHash: null,
    receiptTokenCiphertext: null,
    amount,
    paymentStatus: "PENDING",
    paymentMethod: null,
    payerName: null,
    payerPhone: null,
    payerEmail: null,
    simulated: false,
    failedAttempts: 0,
    lockedUntil: null,
    verificationLockLevel: 0,
    expiresAt: new Date(now.getTime() + SESSION_DAYS * 24 * 60 * 60 * 1000).toISOString(),
    paidAt: null,
    createdAt: now.toISOString(),
  };
  db.payments.push(payment);
  return { payment, token };
}

function findClampByCode(db: DatabaseShape, code: string) {
  return db.clamps.find((clamp) => clamp.clampCode === code.trim().toUpperCase()) ?? null;
}

export function registerDeployment(db: DatabaseShape, input: RegisterInput, actorId: string, now = new Date()) {
  const code = input.clampCode.trim().toUpperCase();
  if (!/^[A-Z0-9-]{3,20}$/.test(code)) {
    throw new OpError("Enter a clamp ID using 3–20 letters, numbers, or hyphens.");
  }
  const deviceId = cleanText(input.deviceId || "");
  if (deviceId.length > 80 || (deviceId && !/^[A-Za-z0-9_-]+$/.test(deviceId))) {
    throw new OpError("Device ID can contain only letters, numbers, hyphens, and underscores.");
  }
  const fields = validateDeployment(db, input);
  let clamp = findClampByCode(db, code);
  if (clamp && (clamp.status === "LOCKED" || clamp.status === "PAID_AWAITING_REMOVAL")) {
    throw new OpError("This clamp is already deployed. Confirm physical removal before registering it again.");
  }
  if (clamp && clamp.status === "AVAILABLE") {
    const open = currentDeployment(db, clamp.id);
    if (open.vehicle && open.payment && open.payment.paymentStatus !== "PAID") {
      throw new OpError("This clamp already has an open deployment. Open its record to update it or record LOCK.");
    }
  }

  const stamp = now.toISOString();
  const previousDeployment = clamp ? currentDeployment(db, clamp.id) : null;
  if (!clamp) {
    clamp = {
      id: randomUUID(),
      clampCode: code,
      status: "AVAILABLE",
      deviceId: deviceId || null,
      releasedBy: null,
      releasedAt: null,
      createdAt: stamp,
      updatedAt: stamp,
    };
    db.clamps.push(clamp);
  } else {
    clamp.status = "AVAILABLE";
    clamp.deviceId = deviceId || clamp.deviceId;
    clamp.releasedBy = null;
    clamp.releasedAt = null;
    clamp.updatedAt = stamp;
  }

  const vehicle: VehicleRecord = {
    id: randomUUID(),
    clampId: clamp.id,
    vehicleRegistration: fields.registration,
    vehicleRegistrationNormalized: fields.normalized,
    vehicleDetails: fields.details,
    fineDescription: fields.description,
    fineAmount: fields.amount,
    deploymentDate: input.deploymentDate,
    officerId: input.officerId,
    createdAt: stamp,
    updatedAt: stamp,
  };
  db.vehicleRecords.push(vehicle);

  // A clamp registered again keeps its history, but any driver session that was
  // never paid must stop resolving so an old QR link cannot pay a stale fine.
  const revoked = revokeOpenSessions(db, clamp.id, actorId, now);
  createSession(db, clamp.id, vehicle.id, fields.amount, now);

  const carryOver = previousDeployment?.payment?.paymentStatus === "PAID"
    ? ` Previous deployment ${previousDeployment.payment.paymentReference} remains paid and read-only.`
    : "";
  addLog(
    db,
    actorId,
    clamp.id,
    "CLAMP_REGISTERED",
    `Registered ${clamp.clampCode} for ${fields.registration}. Status remains Available until physical LOCK is recorded.${carryOver} Revoked ${revoked} stale unpaid driver session(s).`,
    now,
  );
  return clamp.id;
}

export function registerNewDeployment(db: DatabaseShape, input: RegisterInput, actorId: string, now = new Date()) {
  const code = input.clampCode.trim().toUpperCase();
  if (db.clamps.some((clamp) => clamp.clampCode === code)) {
    throw new OpError("This Clamp ID already exists. Open its record to manage or redeploy it.");
  }
  return registerDeployment(db, input, actorId, now);
}

export function updateDeployment(db: DatabaseShape, clampId: string, input: DeploymentPatch, actorId: string, now = new Date()) {
  const clamp = db.clamps.find((item) => item.id === clampId);
  if (!clamp) throw new OpError("Clamp record was not found.");
  if (clamp.status === "PAID_AWAITING_REMOVAL" || clamp.status === "RELEASED") {
    throw new OpError("This deployment can no longer be edited.");
  }
  const current = currentDeployment(db, clamp.id);
  if (!current.vehicle || !current.payment) throw new OpError("This clamp has no open deployment to edit.");
  if (current.payment.paymentStatus === "PAID") throw new OpError("Paid deployment details are locked.");
  const fields = validateDeployment(db, input);
  const previousPlate = current.vehicle.vehicleRegistration;
  current.vehicle.vehicleRegistration = fields.registration;
  current.vehicle.vehicleRegistrationNormalized = fields.normalized;
  current.vehicle.vehicleDetails = fields.details;
  current.vehicle.fineDescription = fields.description;
  current.vehicle.fineAmount = fields.amount;
  current.vehicle.deploymentDate = input.deploymentDate;
  current.vehicle.officerId = input.officerId;
  current.vehicle.updatedAt = now.toISOString();
  current.payment.amount = fields.amount;
  const plateNote = previousPlate === fields.registration ? "" : ` Registration changed from ${previousPlate} to ${fields.registration}.`;
  if (previousPlate !== fields.registration) reissueSession(db, clamp.id, actorId, now);
  addLog(db, actorId, clamp.id, "DEPLOYMENT_UPDATED", `Updated the open deployment for ${clamp.clampCode}.${plateNote}`, now);
}

export function recordLock(db: DatabaseShape, clampId: string, actorId: string | null, source: "officer" | "device", now = new Date()) {
  const clamp = db.clamps.find((item) => item.id === clampId);
  if (!clamp) throw new OpError("Clamp record was not found.");
  const current = currentDeployment(db, clamp.id);
  if (clamp.status !== "AVAILABLE" || !current.vehicle || !current.payment) {
    throw new OpError("LOCK can be recorded only when the clamp is Available and a vehicle record exists.");
  }
  if (current.payment.paymentStatus === "PAID") throw new OpError("This deployment is already paid.");
  clamp.status = "LOCKED";
  clamp.updatedAt = now.toISOString();
  const action = source === "device" ? "DEVICE_LOCK" : "CLAMP_LOCKED";
  const description = source === "device"
    ? `Device reported physical LOCK for ${clamp.clampCode}.`
    : `Recorded physical LOCK for ${clamp.clampCode}. The website does not operate the lock.`;
  addLog(db, actorId, clamp.id, action, description, now);
}

export function reissueSession(db: DatabaseShape, clampId: string, actorId: string, now = new Date()) {
  const clamp = db.clamps.find((item) => item.id === clampId);
  if (!clamp) throw new OpError("Clamp record was not found.");
  const current = currentDeployment(db, clamp.id);
  if (!current.payment || !current.vehicle) throw new OpError("There is no payment session to reissue.");
  if (current.payment.paymentStatus === "PAID") throw new OpError("A paid session cannot be reissued.");
  if (clamp.status === "RELEASED" || clamp.status === "PAID_AWAITING_REMOVAL") {
    throw new OpError("This clamp is not waiting for a new driver session.");
  }
  const token = newToken();
  current.payment.sessionTokenHash = hashToken(token);
  current.payment.tokenCiphertext = encryptToken(token);
  current.payment.paymentStatus = "PENDING";
  current.payment.failedAttempts = 0;
  current.payment.lockedUntil = null;
  current.payment.expiresAt = new Date(now.getTime() + SESSION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  addLog(db, actorId, clamp.id, "SESSION_REISSUED", `Issued a new QR session for ${clamp.clampCode}. The previous driver link no longer works.`, now);
}

/**
 * Expires and unlinks unpaid driver sessions belonging to a clamp.
 *
 * Mirrors `clampease_private.revoke_open_sessions`. Rotating the stored token
 * hash is what actually kills a previously printed QR link; the payment row and
 * its activity history stay in place, and PAID payments are never touched so
 * their receipts remain valid.
 */
export function revokeOpenSessions(db: DatabaseShape, clampId: string, actorId: string | null, now = new Date()) {
  let revoked = 0;

  for (const payment of db.payments) {
    if (payment.clampId !== clampId) continue;
    if (payment.paymentStatus !== "PENDING" && payment.paymentStatus !== "FAILED") continue;

    payment.paymentStatus = "EXPIRED";
    payment.sessionTokenHash = hashToken(newToken());
    payment.tokenCiphertext = "";
    payment.failedAttempts = 0;
    payment.lockedUntil = null;
    payment.verificationLockLevel = 0;
    revoked += 1;
  }

  if (revoked > 0) {
    addLog(
      db,
      actorId,
      clampId,
      "DRIVER_SESSIONS_REVOKED",
      `Revoked ${revoked} stale unpaid driver session(s). Previously issued QR links no longer resolve.`,
      now,
    );
  }

  return revoked;
}

export function markAvailable(db: DatabaseShape, clampId: string, actorId: string, now = new Date()) {
  const clamp = db.clamps.find((item) => item.id === clampId);
  if (!clamp) throw new OpError("Clamp record was not found.");
  if (clamp.status !== "RELEASED") throw new OpError("Only a released clamp can be marked available for the next deployment.");
  if (!clamp.releasedAt) throw new OpError("This clamp has no recorded release metadata to clear.");

  const releasedAt = clamp.releasedAt;
  const revoked = revokeOpenSessions(db, clamp.id, actorId, now);

  clamp.status = "AVAILABLE";
  clamp.releasedBy = null;
  clamp.releasedAt = null;
  clamp.updatedAt = now.toISOString();
  addLog(
    db,
    actorId,
    clamp.id,
    "CLAMP_REDEPLOYED",
    `Redeployed ${clamp.clampCode}: cleared release metadata (previously released ${releasedAt}) and revoked ${revoked} stale unpaid driver session(s). Historical deployments and paid receipts were preserved.`,
    now,
  );
}

/** Local-mode counterpart of the Migration 014 staff listing RPCs. */
export function localStaffDirectory(db: DatabaseShape): StaffDirectory {
  const pending: StaffAccountRow[] = [
    ...(db.pendingStaff ?? []).map((account) => ({
      userId: account.id, email: account.email, fullName: account.fullName, role: null,
      emailConfirmed: account.emailConfirmed, createdAt: account.createdAt,
    })),
    ...db.profiles.filter((profile) => profile.revokedAt).map((profile) => ({
      userId: profile.id, email: profile.email, fullName: profile.fullName, role: null,
      emailConfirmed: true, createdAt: profile.createdAt,
    })),
  ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const staff: StaffAccountRow[] = db.profiles
    .filter((profile) => !profile.revokedAt)
    .map((profile) => ({
      userId: profile.id, email: profile.email, fullName: profile.fullName, role: profile.role,
      emailConfirmed: true, createdAt: profile.createdAt,
    }))
    .sort((a, b) => (a.role || "").localeCompare(b.role || "") || a.email.localeCompare(b.email));
  return { pending, staff };
}

/** Local-mode counterpart of `approve_staff_member` (Migration 014), with the same rules. */
export function approveStaff(db: DatabaseShape, actorId: string, userId: string, role: StaffRole, now = new Date()) {
  if (userId === actorId && role !== "ADMIN") throw new OpError("You cannot remove your own administrator role");
  const pendingIndex = (db.pendingStaff ?? []).findIndex((account) => account.id === userId);
  if (pendingIndex >= 0) {
    const account = db.pendingStaff![pendingIndex];
    if (!account.emailConfirmed) throw new OpError("The account email address has not been confirmed");
    db.pendingStaff!.splice(pendingIndex, 1);
    db.profiles.push({
      id: account.id, fullName: account.fullName, email: account.email, role, passwordHash: account.passwordHash,
      notifyTelegram: false, createdAt: account.createdAt, updatedAt: now.toISOString(), revokedAt: null,
    });
    addLog(db, actorId, null, "STAFF_APPROVED", `Administrator approved ${account.email} as ${role}.`, now);
    return;
  }
  const profile = db.profiles.find((item) => item.id === userId);
  if (!profile) throw new OpError("Staff account was not found");
  const current = profile.revokedAt ? null : profile.role;
  if (current === role) return;
  profile.role = role;
  profile.revokedAt = null;
  profile.updatedAt = now.toISOString();
  addLog(
    db, actorId, null,
    current === null ? "STAFF_APPROVED" : "STAFF_ROLE_CHANGED",
    current === null ? `Administrator approved ${profile.email} as ${role}.` : `Administrator changed ${profile.email} from ${current} to ${role}.`,
    now,
  );
}

/** Local-mode counterpart of `admin_revoke_staff_member` (Migration 014). */
export function revokeStaff(db: DatabaseShape, actorId: string, userId: string, now = new Date()) {
  if (userId === actorId) throw new OpError("You cannot revoke your own staff access");
  const profile = db.profiles.find((item) => item.id === userId);
  if (!profile) throw new OpError("Staff account was not found");
  if (profile.revokedAt) throw new OpError("This account has no staff role to revoke");
  profile.revokedAt = now.toISOString();
  profile.updatedAt = now.toISOString();
  addLog(db, actorId, null, "STAFF_REVOKED", `Administrator removed the ${profile.role} role from ${profile.email}.`, now);
}

/** Same cleaning as clampease_private.normalise_staff_name, without its fallbacks. */
export function cleanStaffName(raw: string) {
  return raw.replace(/[\p{Cc}\s]+/gu, " ").trim();
}

/** Local-mode counterpart of `update_my_profile` (Migration 015): own row, name only, audited. */
export function updateMyProfile(db: DatabaseShape, actorId: string, rawName: string, now = new Date()) {
  const name = cleanStaffName(rawName);
  if (name.length < 2 || name.length > 80) throw new OpError("Display name must be between 2 and 80 characters");
  const profile = db.profiles.find((item) => item.id === actorId);
  if (!profile || profile.revokedAt) throw new OpError("Staff profile was not found");
  if (profile.fullName === name) return name;
  const previous = profile.fullName;
  profile.fullName = name;
  profile.updatedAt = now.toISOString();
  addLog(db, actorId, null, "PROFILE_UPDATED", `Changed display name from "${previous}" to "${name}".`, now);
  return name;
}

/** Local demo mode: stores a new bcrypt hash and invalidates sessions issued earlier. */
export function setLocalPassword(db: DatabaseShape, actorId: string, passwordHash: string, now = new Date()) {
  const profile = db.profiles.find((item) => item.id === actorId);
  if (!profile || profile.revokedAt) throw new OpError("Staff profile was not found");
  profile.passwordHash = passwordHash;
  profile.passwordChangedAt = now.toISOString();
  profile.updatedAt = now.toISOString();
}

/** Local-mode counterpart of the Migration 013 `update_system_settings` RPC. */
export function updateSystemSettings(db: DatabaseShape, actorId: string, telegramNotificationsEnabled: boolean, now = new Date()) {
  if (db.settings.telegramNotificationsEnabled === telegramNotificationsEnabled) return;
  db.settings.telegramNotificationsEnabled = telegramNotificationsEnabled;
  addLog(
    db,
    actorId,
    null,
    "SETTINGS_UPDATED",
    telegramNotificationsEnabled
      ? "Administrator enabled Telegram tamper notifications."
      : "Administrator disabled Telegram tamper notifications.",
    now,
  );
}

export function confirmRemoval(db: DatabaseShape, clampId: string, actorId: string, now = new Date()) {
  const clamp = db.clamps.find((item) => item.id === clampId);
  if (!clamp) throw new OpError("Clamp record was not found.");
  if (clamp.status !== "PAID_AWAITING_REMOVAL") {
    throw new OpError("Physical removal can be confirmed only after the fine is paid and the clamp is awaiting removal.");
  }
  const stamp = now.toISOString();
  clamp.status = "RELEASED";
  clamp.releasedBy = actorId;
  clamp.releasedAt = stamp;
  clamp.updatedAt = stamp;
  addLog(db, actorId, clamp.id, "REMOVAL_CONFIRMED", `Confirmed physical removal of ${clamp.clampCode}. No unlock command was sent to the device.`, now);
}

export function acknowledgeAlert(db: DatabaseShape, alertId: string, actorId: string, now = new Date()) {
  const alert = db.tamperAlerts.find((item) => item.id === alertId);
  if (!alert) throw new OpError("Alert record was not found.");
  if (alert.alertStatus === "ACKNOWLEDGED") throw new OpError("This alert is already acknowledged.");
  const stamp = now.toISOString();
  alert.alertStatus = "ACKNOWLEDGED";
  alert.acknowledgedBy = actorId;
  alert.acknowledgedAt = stamp;
  const clamp = db.clamps.find((item) => item.id === alert.clampId);
  addLog(db, actorId, alert.clampId, "ALERT_ACKNOWLEDGED", `Acknowledged ${alertTypeLabel(alert.alertType)} on ${clamp?.clampCode ?? "a clamp"}.`, now);
}

export function expirePaymentIfNeeded(db: DatabaseShape, payment: Payment, now = new Date()) {
  if ((payment.paymentStatus === "PENDING" || payment.paymentStatus === "FAILED") && new Date(payment.expiresAt).getTime() < now.getTime()) {
    payment.paymentStatus = "EXPIRED";
    addLog(db, null, payment.clampId, "PAYMENT_EXPIRED", `Payment session ${payment.paymentReference} expired before payment.`, now);
    return true;
  }
  return false;
}

export function paymentBySessionToken(db: DatabaseShape, sessionToken: string) {
  const hash = hashToken(sessionToken);
  return db.payments.find((payment) => sameValue(payment.sessionTokenHash, hash)) ?? null;
}

function activeLockMessage(payment: Payment, now: Date) {
  const remaining = payment.lockedUntil ? new Date(payment.lockedUntil).getTime() - now.getTime() : 0;
  return `Too many incorrect attempts. Please wait ${lockoutLabel(Math.max(remaining, BASE_LOCKOUT_MS))} and try again.`;
}

export function assertVerificationOpen(db: DatabaseShape, payment: Payment, now = new Date()) {
  expirePaymentIfNeeded(db, payment, now);
  if (payment.lockedUntil && new Date(payment.lockedUntil).getTime() > now.getTime()) {
    throw new OpError(activeLockMessage(payment, now));
  }
  if (payment.paymentStatus === "EXPIRED") {
    throw new OpError("This payment link has expired. Please contact the officer on site.");
  }
}

export function verifyRegistration(db: DatabaseShape, sessionToken: string, enteredRegistration: string, now = new Date()) {
  const payment = paymentBySessionToken(db, sessionToken);
  if (!payment) throw new OpError("This payment link is invalid or has expired.");

  if (payment.lockedUntil && new Date(payment.lockedUntil).getTime() > now.getTime()) {
    return { paymentId: null, error: activeLockMessage(payment, now) };
  }

  // An elapsed lockout is cleared, but the escalation level is retained for the
  // life of the payment session so repeat attempts keep receiving longer locks.
  if (payment.lockedUntil) {
    payment.lockedUntil = null;
    payment.failedAttempts = 0;
  }

  if (expirePaymentIfNeeded(db, payment, now) || payment.paymentStatus === "EXPIRED") {
    return { paymentId: null, error: "This payment link has expired. Please contact the officer on site." };
  }

  const vehicle = db.vehicleRecords.find((record) => record.id === payment.vehicleRecordId);
  if (!vehicle) throw new OpError("This payment link is invalid or has expired.");

  const entered = normaliseRegistration(enteredRegistration);
  if (!sameValue(entered, vehicle.vehicleRegistrationNormalized)) {
    payment.failedAttempts += 1;

    if (payment.failedAttempts >= MAX_FAILURES) {
      const level = Math.min((payment.verificationLockLevel ?? 0) + 1, MAX_LOCKOUT_LEVEL);
      const duration = lockoutMs(level);
      payment.failedAttempts = 0;
      payment.verificationLockLevel = level;
      payment.lockedUntil = new Date(now.getTime() + duration).toISOString();
      addLog(
        db,
        null,
        payment.clampId,
        "VERIFICATION_LOCKED",
        `Vehicle verification locked for ${lockoutLabel(duration)} after repeated incorrect attempts on ${payment.paymentReference} (escalation level ${level}).`,
        now,
      );
      return { paymentId: null, error: `Too many incorrect attempts. Please wait ${lockoutLabel(duration)} and try again.` };
    }

    addLog(db, null, payment.clampId, "VERIFICATION_FAILED", `Incorrect vehicle verification attempt on ${payment.paymentReference}. The entered number was not stored.`, now);
    return { paymentId: null, error: "The vehicle registration number does not match our records. Please check and try again." };
  }

  payment.failedAttempts = 0;
  payment.lockedUntil = null;
  payment.verificationLockLevel = 0;
  addLog(db, null, payment.clampId, "DRIVER_VERIFIED", `Vehicle registration was verified for ${payment.paymentReference}.`, now);
  return { paymentId: payment.id, error: null };
}

export function savePayer(db: DatabaseShape, sessionToken: string, input: { fullName: string; phone: string; email: string }, now = new Date()) {
  const payment = paymentBySessionToken(db, sessionToken);
  if (!payment) throw new OpError("This payment link is invalid or has expired.");
  assertVerificationOpen(db, payment, now);
  if (payment.paymentStatus === "PAID") throw new OpError("This fine has already been paid.");
  const fullName = cleanText(input.fullName);
  const phone = normalisePhone(input.phone);
  const email = cleanText(input.email);
  if (fullName.length < 2 || fullName.length > 80) throw new OpError("Enter your full name.");
  if (!isPhone(phone)) throw new OpError("Enter a valid phone number.");
  if (email && !isEmail(email)) throw new OpError("Enter a valid email address, or leave it blank.");
  payment.payerName = fullName;
  payment.payerPhone = phone;
  payment.payerEmail = email || null;
}

function payableOrThrow(db: DatabaseShape, sessionToken: string, now: Date) {
  const payment = paymentBySessionToken(db, sessionToken);
  if (!payment) throw new OpError("This payment link is invalid or has expired.");
  assertVerificationOpen(db, payment, now);
  const clamp = db.clamps.find((item) => item.id === payment.clampId);
  if (!clamp) throw new OpError("This payment link is invalid or has expired.");
  if (payment.paymentStatus === "PAID" || clamp.status === "PAID_AWAITING_REMOVAL" || clamp.status === "RELEASED") {
    throw new OpError("This fine has already been paid.", "ALREADY_PAID");
  }
  if (clamp.status !== "LOCKED") throw new OpError("This wheel clamp is not locked yet. Please contact the officer on site.");
  if (payment.paymentStatus !== "PENDING" && payment.paymentStatus !== "FAILED") {
    throw new OpError("This payment session cannot accept a payment.");
  }
  if (!payment.payerName || !payment.payerPhone) throw new OpError("Enter your name and phone number before payment.");
  return { payment, clamp };
}

export function completeSimulatedPayment(db: DatabaseShape, sessionToken: string, now = new Date()) {
  const { payment, clamp } = payableOrThrow(db, sessionToken, now);
  const receiptToken = newToken();
  const year = klYear(now);
  payment.paymentStatus = "PAID";
  payment.paymentMethod = "SIMULATED";
  payment.simulated = true;
  payment.paidAt = now.toISOString();
  payment.receiptNumber = nextCode(
    db.payments.map((item) => item.receiptNumber || ""),
    `CE-${year}-`,
  );
  payment.receiptTokenHash = hashToken(receiptToken);
  payment.receiptTokenCiphertext = encryptToken(receiptToken);
  clamp.status = "PAID_AWAITING_REMOVAL";
  clamp.updatedAt = now.toISOString();
  addLog(db, null, clamp.id, "PAYMENT_PAID", `Simulated payment ${payment.paymentReference} was verified for ${clamp.clampCode}. Clamp status is Paid — awaiting removal. No unlock command was sent.`, now);
}

export function failSimulatedPayment(db: DatabaseShape, sessionToken: string, now = new Date()) {
  const { payment, clamp } = payableOrThrow(db, sessionToken, now);
  payment.paymentStatus = "FAILED";
  payment.paymentMethod = "SIMULATED";
  payment.simulated = true;
  payment.paidAt = null;
  addLog(db, null, clamp.id, "PAYMENT_FAILED", `Simulated payment ${payment.paymentReference} was marked failed. The clamp stays Locked.`, now);
}

export function driverReceiptToken(db: DatabaseShape, sessionToken: string) {
  const payment = paymentBySessionToken(db, sessionToken);
  if (!payment?.receiptTokenCiphertext || payment.paymentStatus !== "PAID") return null;
  return decryptToken(payment.receiptTokenCiphertext);
}

const ALERT_DESCRIPTIONS: Record<AlertType, string> = {
  VIBRATION_DETECTED: "The vibration sensor reported movement on the deployed clamp.",
  SUSPECTED_VANDALISM: "The device reported a vibration pattern classified as suspected vandalism.",
  TAMPER_WIRE_DISCONNECTED: "The tamper-detection wire was reported open or disconnected.",
};

export function recordHardwareEvent(
  db: DatabaseShape,
  input: { deviceId?: string; clampCode?: string; event: "LOCK" | "WAKE" | AlertType; occurredAt: string },
) {
  const occurred = new Date(input.occurredAt);
  const clamp = db.clamps.find((item) => {
    if (input.clampCode && item.clampCode === input.clampCode.trim().toUpperCase()) return true;
    if (input.deviceId && item.deviceId === input.deviceId.trim()) return true;
    return false;
  });
  if (!clamp) throw new OpError("No clamp matches that device ID or clamp ID.");
  if (input.event === "WAKE") {
    addLog(db, null, clamp.id, "DEVICE_WAKE", `Device reported Wake-Up on ${clamp.clampCode}.`, occurred);
    return { kind: "wake" as const, clampId: clamp.id, suppressTelegram: false };
  }
  if (input.event === "LOCK") {
    recordLock(db, clamp.id, null, "device", occurred);
    return { kind: "lock" as const, clampId: clamp.id, suppressTelegram: false };
  }
  const recent = db.tamperAlerts.filter((alert) => {
    return alert.clampId === clamp.id && alert.source === "HARDWARE" && occurred.getTime() - new Date(alert.detectedAt).getTime() < 10 * 60 * 1000 && occurred.getTime() - new Date(alert.detectedAt).getTime() >= 0;
  });
  const alert = {
    id: randomUUID(),
    clampId: clamp.id,
    alertType: input.event,
    description: ALERT_DESCRIPTIONS[input.event],
    alertStatus: "OPEN" as const,
    source: "HARDWARE" as const,
    telegramNotified: false,
    telegramError: null,
    detectedAt: occurred.toISOString(),
    acknowledgedBy: null,
    acknowledgedAt: null,
  };
  db.tamperAlerts.push(alert);
  addLog(db, null, clamp.id, "ALERT_DETECTED", `${alertTypeLabel(input.event)} received from the device for ${clamp.clampCode}.`, occurred);
  return { kind: "alert" as const, alertId: alert.id, clampId: clamp.id, suppressTelegram: recent.length >= 8 };
}

export function markTelegramResult(db: DatabaseShape, alertId: string, result: { notified: boolean; error: string | null }) {
  const alert = db.tamperAlerts.find((item) => item.id === alertId);
  if (!alert) return;
  alert.telegramNotified = result.notified;
  alert.telegramError = result.error;
}

export function updateOfficerSettings(
  db: DatabaseShape,
  officerId: string,
  input: { fullName: string; notifyTelegram: boolean; telegramNotificationsEnabled: boolean },
  now = new Date(),
) {
  const profile = db.profiles.find((item) => item.id === officerId);
  if (!profile) throw new OpError("Officer profile was not found.");
  const fullName = cleanText(input.fullName);
  if (fullName.length < 2 || fullName.length > 80) throw new OpError("Enter your name.");
  profile.fullName = fullName;
  profile.notifyTelegram = input.notifyTelegram;
  profile.updatedAt = now.toISOString();
  db.settings.telegramNotificationsEnabled = input.telegramNotificationsEnabled;
  addLog(db, officerId, null, "PROFILE_UPDATED", `${fullName} updated account and notification settings.`, now);
}

export function findClampForEvent(db: DatabaseShape, deviceId?: string, clampCode?: string) {
  return db.clamps.find((item) => {
    if (clampCode && item.clampCode === clampCode.trim().toUpperCase()) return true;
    if (deviceId && item.deviceId === deviceId.trim()) return true;
    return false;
  }) ?? null;
}

export function publicProfile(profile: Profile) {
  const copy = { ...profile };
  delete copy.passwordHash;
  return copy;
}
