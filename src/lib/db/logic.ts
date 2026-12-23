import { createHmac, randomBytes, randomUUID } from "crypto";
import { decryptToken, encryptToken, hashToken, newToken, sameValue } from "@/lib/crypto";
import { OpError } from "@/lib/errors";
import { money, todayInKualaLumpur } from "@/lib/format";
import { alertTypeLabel } from "@/lib/labels";
import { cleanText, displayRegistration, isEmail, isPhone, normalisePhone, normaliseRegistration } from "@/lib/registration";
import { cleanVehicleInfo } from "@/lib/vehicle-info";
import { DEVICE_EVENTS } from "@/lib/types";
import type { CheckoutState, Clamp, ClampInventoryRow, DatabaseShape, DeviceIngestResult, DeviceNotification, DriverAssistResult, StripeEventInput, StripeEventOutcome, DeployableClamp, DriverOutcome, FineType, Payment, Profile, StaffAccountRow, StaffDirectory, StaffRole, VehicleRecord } from "@/lib/types";

const SESSION_DAYS = 14;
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

/** What an OFFICER submits. Fine description, amount and officer are never client input. */
export interface DeploymentInput {
  fineTypeId: string;
  vehicleRegistration: string;
  vehicleDetails: string;
  /** Migration 021. Parking no. is optional; brand, model and colour are required. */
  parkingNo: string;
  vehicleBrand: string;
  vehicleModel: string;
  vehicleColour: string;
  deploymentDate: string;
}

export interface DeployInput extends DeploymentInput {
  clampId: string;
}

/** Same illustrative samples, codes and amounts as Migration 016 (NO-COUPON retired by Migration 020). */
const SAMPLE_FINE_TYPES: Array<[code: string, description: string, amountRm: number]> = [
  ["NO-PARKING", "Parking in a no-parking zone or on a double yellow line", 100],
  ["NO-COUPON", "Parking without a valid parking coupon or e-parking payment", 30],
  ["OVERSTAY", "Parking beyond the paid or permitted time", 50],
  ["OKU-BAY", "Parking in a disabled (OKU) bay without a valid permit", 300],
  ["DOUBLE-PARK", "Double parking or obstructing other vehicles", 100],
  ["EMERGENCY", "Obstructing an emergency access, fire lane or hydrant", 150],
  ["BUS-LANE", "Stopping or parking in a bus lane or bus stop", 100],
  ["RESERVED-BAY", "Parking in a reserved or permit-only bay without authorisation", 80],
];

/**
 * Sample codes retired from use (Migration 020). They stay in the list, inactive, so IDs
 * (derived from list position) stay stable and any historical deployment keeps its reference.
 */
const RETIRED_SAMPLE_FINE_CODES = new Set(["NO-COUPON"]);

export function sampleFineTypes(now = new Date()): FineType[] {
  const stamp = now.toISOString();
  return SAMPLE_FINE_TYPES.map(([code, description, amountRm], index) => ({
    id: `f1000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    code, description, amountRm, active: !RETIRED_SAMPLE_FINE_CODES.has(code), isSample: true, createdAt: stamp, updatedAt: stamp,
  }));
}

function fineTypes(db: DatabaseShape) {
  db.fineTypes ??= sampleFineTypes();
  return db.fineTypes;
}

const FINE_CODE = /^[A-Z0-9-]{2,20}$/;
const CLAMP_CODE = /^[A-Z0-9-]{3,20}$/;
const DEVICE_ID = /^[A-Za-z0-9_-]{1,80}$/;

function fineTypeFields(rawDescription: string, rawAmount: number) {
  const description = cleanText(rawDescription);
  const amount = money(rawAmount);
  if (description.length < 5 || description.length > 400 || !Number.isFinite(rawAmount) || amount !== rawAmount || amount < 0 || amount > 100000) {
    throw new OpError("Fine type details are invalid");
  }
  return { description, amount };
}

/** Local-mode counterpart of `create_fine_type` (Migration 016). */
export function createFineType(db: DatabaseShape, actorId: string, input: { code: string; description: string; amountRm: number }, now = new Date()) {
  const code = input.code.trim().toUpperCase();
  if (!FINE_CODE.test(code)) throw new OpError("Fine type details are invalid");
  const { description, amount } = fineTypeFields(input.description, input.amountRm);
  const list = fineTypes(db);
  if (list.some((item) => item.code === code)) throw new OpError("A fine type with this code already exists");
  const stamp = now.toISOString();
  const fineType: FineType = { id: randomUUID(), code, description, amountRm: amount, active: true, isSample: false, createdAt: stamp, updatedAt: stamp };
  list.push(fineType);
  addLog(db, actorId, null, "FINE_TYPE_CREATED", `Administrator created fine type ${code} (RM ${amount.toFixed(2)}): ${description}`, now);
  return fineType.id;
}

/** Local-mode counterpart of `update_fine_type`: clears the sample flag; issued fines keep their amount. */
export function updateFineType(db: DatabaseShape, actorId: string, fineTypeId: string, input: { description: string; amountRm: number }, now = new Date()) {
  const { description, amount } = fineTypeFields(input.description, input.amountRm);
  const fineType = fineTypes(db).find((item) => item.id === fineTypeId);
  if (!fineType) throw new OpError("Fine type was not found");
  if (fineType.description === description && fineType.amountRm === amount) return;
  const previous = fineType.amountRm;
  fineType.description = description;
  fineType.amountRm = amount;
  fineType.isSample = false;
  fineType.updatedAt = now.toISOString();
  addLog(db, actorId, null, "FINE_TYPE_UPDATED", `Administrator updated fine type ${fineType.code}: RM ${previous.toFixed(2)} -> RM ${amount.toFixed(2)}. Existing deployments keep their recorded amount.`, now);
}

/** Local-mode counterpart of `set_fine_type_active`. */
export function setFineTypeActive(db: DatabaseShape, actorId: string, fineTypeId: string, active: boolean, now = new Date()) {
  const fineType = fineTypes(db).find((item) => item.id === fineTypeId);
  if (!fineType) throw new OpError("Fine type was not found");
  if (fineType.active === active) return;
  fineType.active = active;
  fineType.updatedAt = now.toISOString();
  addLog(db, actorId, null, active ? "FINE_TYPE_ACTIVATED" : "FINE_TYPE_DEACTIVATED", `Administrator ${active ? "reactivated" : "deactivated"} fine type ${fineType.code}.`, now);
}

function cleanDeviceId(raw: string | null | undefined) {
  const deviceId = (raw || "").trim();
  if (deviceId && !DEVICE_ID.test(deviceId)) throw new OpError("Clamp details are invalid");
  return deviceId || null;
}

/** Local-mode counterpart of `register_clamp`: ADMIN adds an AVAILABLE clamp to the inventory. */
export function addClamp(db: DatabaseShape, actorId: string, rawCode: string, rawDeviceId: string | null, now = new Date()) {
  const code = rawCode.trim().toUpperCase();
  if (!CLAMP_CODE.test(code)) throw new OpError("Clamp details are invalid");
  const deviceId = cleanDeviceId(rawDeviceId);
  if (db.clamps.some((clamp) => clamp.clampCode === code)) throw new OpError("A clamp with this Clamp ID already exists");
  if (deviceId && db.clamps.some((clamp) => clamp.deviceId === deviceId)) throw new OpError("This device ID is already assigned to another clamp");
  const stamp = now.toISOString();
  const id = randomUUID();
  const qrToken = newToken();
  db.clamps.push({
    id, clampCode: code, status: "AVAILABLE", deviceId, releasedBy: null, releasedAt: null, createdAt: stamp, updatedAt: stamp,
    qrTokenHash: hashToken(qrToken), qrTokenCiphertext: encryptToken(qrToken),
  });
  addLog(db, actorId, id, "CLAMP_ADDED", `Administrator added ${code} to the clamp inventory${deviceId ? ` with device ${deviceId}` : ""} and issued its driver QR.`, now);
  return id;
}

/** Local-mode counterpart of `update_clamp_device`. */
export function updateClampDevice(db: DatabaseShape, actorId: string, clampId: string, rawDeviceId: string | null, now = new Date()) {
  const deviceId = cleanDeviceId(rawDeviceId);
  const clamp = db.clamps.find((item) => item.id === clampId);
  if (!clamp) throw new OpError("Clamp record was not found");
  if (clamp.status === "LOCKED" || clamp.status === "PAID_AWAITING_REMOVAL") {
    throw new OpError("Device ID can only be changed while the clamp is not deployed");
  }
  if (clamp.deviceId === deviceId) return;
  if (deviceId && db.clamps.some((item) => item.deviceId === deviceId && item.id !== clampId)) {
    throw new OpError("This device ID is already assigned to another clamp");
  }
  const previous = clamp.deviceId;
  clamp.deviceId = deviceId;
  clamp.updatedAt = now.toISOString();
  addLog(db, actorId, clamp.id, "CLAMP_DEVICE_UPDATED", `Administrator changed the device ID of ${clamp.clampCode} from ${previous || "none"} to ${deviceId || "none"}.`, now);
}

function hasOpenDeployment(db: DatabaseShape, clampId: string) {
  return db.payments.some((payment) => payment.clampId === clampId && (payment.paymentStatus === "PENDING" || payment.paymentStatus === "FAILED"));
}

/** AVAILABLE inventory clamps an OFFICER may deploy (same rule as `deploy_clamp`). */
export function deployableClamps(db: DatabaseShape): DeployableClamp[] {
  return db.clamps
    .filter((clamp) => clamp.status === "AVAILABLE" && !hasOpenDeployment(db, clamp.id))
    .map((clamp) => ({ id: clamp.id, clampCode: clamp.clampCode, deviceId: clamp.deviceId }))
    .sort((a, b) => a.clampCode.localeCompare(b.clampCode));
}

export function clampInventory(db: DatabaseShape): ClampInventoryRow[] {
  return db.clamps
    .map((clamp) => ({ id: clamp.id, clampCode: clamp.clampCode, status: clamp.status, deviceId: clamp.deviceId, hasOpenDeployment: hasOpenDeployment(db, clamp.id), createdAt: clamp.createdAt }))
    .sort((a, b) => a.clampCode.localeCompare(b.clampCode));
}

export function activeFineTypes(db: DatabaseShape) {
  return fineTypes(db).filter((item) => item.active).sort((a, b) => a.code.localeCompare(b.code));
}

export function allFineTypes(db: DatabaseShape) {
  return [...fineTypes(db)].sort((a, b) => Number(b.active) - Number(a.active) || a.code.localeCompare(b.code));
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

/**
 * The deployment staff pages present as a clamp's current one. An AVAILABLE clamp
 * shows its newest record only while that deployment is still open (PENDING / FAILED,
 * physical LOCK not yet recorded). After removal and "return to service" the paid
 * vehicle has left and belongs to the history, not to the clamp's current state.
 * Display only: no record is changed, and the lifecycle rules keep using
 * currentDeployment.
 */
export function presentedDeployment(db: DatabaseShape, clamp: Pick<Clamp, "id" | "status">) {
  const current = currentDeployment(db, clamp.id);
  const open = current.payment?.paymentStatus === "PENDING" || current.payment?.paymentStatus === "FAILED";
  if (clamp.status === "AVAILABLE" && !open) return { vehicle: null, payment: null };
  return current;
}

/** The deploying OFFICER's own active profile (`deploy_clamp` uses auth.uid()). */
function deployingOfficer(db: DatabaseShape, actorId: string) {
  const officer = db.profiles.find((profile) => profile.id === actorId && !profile.revokedAt);
  if (!officer || officer.role !== "OFFICER") throw new OpError("Only an Officer may deploy or edit a clamp deployment.");
  return officer;
}

function validateDeployment(input: DeploymentInput, now: Date) {
  const registration = displayRegistration(input.vehicleRegistration);
  const normalized = normaliseRegistration(registration);
  if (normalized.length < 2 || normalized.length > 12) {
    throw new OpError("Enter a valid vehicle registration number.");
  }
  const vehicle = cleanVehicleInfo(input);
  const deploymentDate = new Date(`${input.deploymentDate}T00:00:00.000Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(input.deploymentDate) ||
    Number.isNaN(deploymentDate.getTime()) ||
    deploymentDate.toISOString().slice(0, 10) !== input.deploymentDate
  ) {
    throw new OpError("Enter a valid deployment date.");
  }
  // Same rule as deploy_clamp / update_deployment_details (Migration 024): no date after today in Kuala Lumpur.
  if (input.deploymentDate > todayInKualaLumpur(now)) {
    throw new OpError("The deployment date cannot be in the future.");
  }
  return { registration, normalized, details: vehicle.vehicleDetails, vehicle };
}

function activeFineTypeOrThrow(db: DatabaseShape, fineTypeId: string) {
  const fineType = fineTypes(db).find((item) => item.id === fineTypeId && item.active);
  if (!fineType) throw new OpError("Fine type is not available");
  return fineType;
}

function klYear(now: Date) {
  return Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric" }).format(now));
}

function nextCode(existing: string[], prefix: string) {
  const numbers = existing.map((value) => (value.startsWith(prefix) ? Number(value.slice(prefix.length)) : 0));
  const next = Math.max(0, ...numbers) + 1;
  return `${prefix}${String(next).padStart(4, "0")}`;
}

/** A hash nobody knows the preimage of: no driver session exists until a plate match. */
function unusableSessionHash() {
  return hashToken(newToken());
}

function createSession(db: DatabaseShape, clampId: string, vehicleId: string, amount: number, now: Date) {
  const year = klYear(now);
  const payment: Payment = {
    id: randomUUID(),
    clampId,
    vehicleRecordId: vehicleId,
    paymentReference: nextCode(db.payments.map((item) => item.paymentReference), `PAY-${year}-`),
    sessionTokenHash: unusableSessionHash(),
    tokenCiphertext: "",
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
  return payment;
}

/**
 * Local-mode counterpart of `deploy_clamp` (Migration 016): an OFFICER deploys an
 * AVAILABLE inventory clamp. The fine description and amount are copied from the
 * fine type and the responsible officer is the caller.
 */
export function deployClamp(db: DatabaseShape, input: DeployInput, actorId: string, now = new Date()) {
  deployingOfficer(db, actorId);
  const fields = validateDeployment(input, now);
  const fineType = activeFineTypeOrThrow(db, input.fineTypeId);
  const clamp = db.clamps.find((item) => item.id === input.clampId);
  if (!clamp) throw new OpError("Clamp record was not found");
  if (clamp.status !== "AVAILABLE") throw new OpError("Only an AVAILABLE clamp can be deployed");
  if (hasOpenDeployment(db, clamp.id)) throw new OpError("This clamp already has an open deployment");

  const stamp = now.toISOString();
  const vehicle: VehicleRecord = {
    id: randomUUID(),
    clampId: clamp.id,
    vehicleRegistration: fields.registration,
    vehicleRegistrationNormalized: fields.normalized,
    vehicleDetails: fields.details,
    parkingNo: fields.vehicle.parkingNo,
    vehicleBrand: fields.vehicle.vehicleBrand,
    vehicleModel: fields.vehicle.vehicleModel,
    vehicleColour: fields.vehicle.vehicleColour,
    fineDescription: fineType.description,
    fineAmount: fineType.amountRm,
    deploymentDate: input.deploymentDate,
    officerId: actorId,
    fineTypeId: fineType.id,
    createdAt: stamp,
    updatedAt: stamp,
  };
  db.vehicleRecords.push(vehicle);
  createSession(db, clamp.id, vehicle.id, fineType.amountRm, now);
  addLog(
    db, actorId, clamp.id, "CLAMP_DEPLOYED",
    `Deployed ${clamp.clampCode} on ${fields.registration} for ${fineType.code} (RM ${fineType.amountRm.toFixed(2)}). Status remains Available until physical LOCK is recorded.`,
    now,
  );
  return clamp.id;
}

/**
 * Local-mode counterpart of `update_deployment_details`: keeping the fine type keeps
 * the recorded fine; another fine type is re-read. The responsible officer is unchanged.
 */
export function updateDeployment(db: DatabaseShape, clampId: string, input: DeploymentInput, actorId: string, now = new Date()) {
  deployingOfficer(db, actorId);
  const fields = validateDeployment(input, now);
  if (!input.fineTypeId) throw new OpError("Select a fine type.");
  const clamp = db.clamps.find((item) => item.id === clampId);
  if (!clamp) throw new OpError("Clamp record was not found");
  const current = currentDeployment(db, clamp.id);
  if (!current.vehicle) throw new OpError("Vehicle deployment record was not found");
  if (!current.payment) throw new OpError("Payment record was not found");
  if ((current.payment.paymentStatus !== "PENDING" && current.payment.paymentStatus !== "FAILED") || clamp.status === "PAID_AWAITING_REMOVAL" || clamp.status === "RELEASED") {
    throw new OpError("This deployment can no longer be edited");
  }
  let description = current.vehicle.fineDescription;
  let amount = current.vehicle.fineAmount;
  if ((current.vehicle.fineTypeId ?? null) !== input.fineTypeId) {
    const fineType = activeFineTypeOrThrow(db, input.fineTypeId);
    description = fineType.description;
    amount = fineType.amountRm;
  }
  const previousPlate = current.vehicle.vehicleRegistration;
  current.vehicle.vehicleRegistration = fields.registration;
  current.vehicle.vehicleRegistrationNormalized = fields.normalized;
  current.vehicle.vehicleDetails = fields.details;
  current.vehicle.parkingNo = fields.vehicle.parkingNo;
  current.vehicle.vehicleBrand = fields.vehicle.vehicleBrand;
  current.vehicle.vehicleModel = fields.vehicle.vehicleModel;
  current.vehicle.vehicleColour = fields.vehicle.vehicleColour;
  current.vehicle.fineDescription = description;
  current.vehicle.fineAmount = amount;
  current.vehicle.fineTypeId = input.fineTypeId;
  current.vehicle.deploymentDate = input.deploymentDate;
  current.vehicle.updatedAt = now.toISOString();
  current.payment.amount = amount;
  const plateChanged = previousPlate !== fields.registration;
  // A corrected plate ends any driver session opened with the old plate.
  if (plateChanged) current.payment.sessionTokenHash = unusableSessionHash();
  addLog(db, actorId, clamp.id, "DEPLOYMENT_UPDATED",
    `Updated the unpaid deployment for ${clamp.clampCode}.${plateChanged ? " Registration changed; any open driver session was ended." : ""}`, now);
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

/** Local-mode counterpart of `rotate_clamp_qr` (Migration 017): ADMIN issues or rotates the fixed clamp QR. */
export function rotateClampQr(db: DatabaseShape, actorId: string, clampId: string, now = new Date()) {
  const clamp = db.clamps.find((item) => item.id === clampId);
  if (!clamp) throw new OpError("Clamp record was not found");
  const hadToken = Boolean(clamp.qrTokenHash);
  const token = newToken();
  clamp.qrTokenHash = hashToken(token);
  clamp.qrTokenCiphertext = encryptToken(token);
  clamp.updatedAt = now.toISOString();
  addLog(db, actorId, clamp.id, hadToken ? "CLAMP_QR_ROTATED" : "CLAMP_QR_ISSUED",
    hadToken ? `Administrator rotated the driver QR for ${clamp.clampCode}. The previous QR no longer works.` : `Administrator issued a driver QR for ${clamp.clampCode}.`, now);
}

export function clampQrToken(db: DatabaseShape, clampId: string) {
  const clamp = db.clamps.find((item) => item.id === clampId);
  return clamp?.qrTokenCiphertext ? decryptToken(clamp.qrTokenCiphertext) : null;
}

const DRIVER_WINDOW_MS = 15 * 60 * 1000;
const DRIVER_DECAY_MS = 24 * 60 * 60 * 1000;

/**
 * Local-mode counterpart of `open_driver_session` (Migration 017). Matches the plate
 * against the CURRENT deployment of a LOCKED / PAID_AWAITING_REMOVAL clamp only;
 * every other case is the same NO_MATCH. Failures count per client key (browser
 * cookie: 5, IP: 20 per 15 minutes) with escalating locks, never per clamp.
 */
export function openDriverSession(
  db: DatabaseShape,
  input: { clampToken: string | null; clampCode: string | null; registration: string; clientKeys: string[]; sessionTokenHash: string },
  now = new Date(),
): { outcome: DriverOutcome; paymentId: string | null } {
  if (!input.clientKeys.length || input.clientKeys.some((key) => !/^[ci]:[0-9a-f]{64}$/.test(key)) || !input.clientKeys.some((key) => key.startsWith("c:"))) {
    throw new OpError("Driver request is invalid");
  }
  const limits = (db.driverAttempts ??= {});
  const nowMs = now.getTime();
  let locked = false;
  for (const key of input.clientKeys) {
    const row = (limits[key] ??= { failedAttempts: 0, windowStartedAt: null, lockedUntil: null, lockLevel: 0, lastFailedAt: null });
    if (row.lastFailedAt && Date.parse(row.lastFailedAt) < nowMs - DRIVER_DECAY_MS) {
      Object.assign(row, { failedAttempts: 0, windowStartedAt: null, lockedUntil: null, lockLevel: 0 });
    } else if (row.lockedUntil && Date.parse(row.lockedUntil) > nowMs) {
      locked = true;
    } else if (row.lockedUntil) {
      Object.assign(row, { lockedUntil: null, failedAttempts: 0, windowStartedAt: now.toISOString() });
    } else if (!row.windowStartedAt || Date.parse(row.windowStartedAt) + DRIVER_WINDOW_MS <= nowMs) {
      Object.assign(row, { failedAttempts: 0, windowStartedAt: now.toISOString() });
    }
  }
  if (locked) return { outcome: "LOCKED", paymentId: null };

  const clamp = input.clampToken
    ? db.clamps.find((item) => item.qrTokenHash && sameValue(item.qrTokenHash, hashToken(input.clampToken!)))
    : input.clampCode ? db.clamps.find((item) => item.clampCode === input.clampCode!.trim().toUpperCase()) : undefined;
  const entered = normaliseRegistration(input.registration);
  let payment: Payment | null = null;
  if (clamp && (clamp.status === "LOCKED" || clamp.status === "PAID_AWAITING_REMOVAL") && /^[A-Z0-9]{2,12}$/.test(entered)) {
    const current = currentDeployment(db, clamp.id);
    if (current.vehicle && current.payment && sameValue(current.vehicle.vehicleRegistrationNormalized, entered)) payment = current.payment;
  }

  if (!clamp || !payment) {
    for (const key of input.clientKeys) {
      const row = limits[key];
      const threshold = key.startsWith("c:") ? 5 : 20;
      row.lastFailedAt = now.toISOString();
      if (row.failedAttempts + 1 >= threshold) {
        row.lockLevel = Math.min(row.lockLevel + 1, MAX_LOCKOUT_LEVEL);
        row.lockedUntil = new Date(nowMs + lockoutMs(row.lockLevel)).toISOString();
        row.failedAttempts = 0;
        row.windowStartedAt = now.toISOString();
        locked = true;
      } else {
        row.failedAttempts += 1;
      }
    }
    if (locked) {
      addLog(db, null, null, "VERIFICATION_LOCKED", "A driver client was locked out after repeated incorrect plate attempts.", now);
      return { outcome: "LOCKED", paymentId: null };
    }
    return { outcome: "NO_MATCH", paymentId: null };
  }

  for (const key of input.clientKeys) {
    if (key.startsWith("c:")) Object.assign(limits[key], { failedAttempts: 0, lockedUntil: null, lockLevel: 0, windowStartedAt: null });
  }
  expirePaymentIfNeeded(db, payment, now);
  // Re-key the session: only this browser holds the new token.
  payment.sessionTokenHash = input.sessionTokenHash;
  payment.tokenCiphertext = "";
  addLog(db, null, clamp.id, "DRIVER_VERIFIED", `Vehicle registration was verified for ${payment.paymentReference}.`, now);
  return { outcome: "MATCH", paymentId: payment.id };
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

/** Local-mode counterpart of `rotate_device_secret` (Migration 018): ADMIN only, returned once, stored encrypted. */
export function rotateDeviceSecret(db: DatabaseShape, actorId: string, clampId: string, now = new Date()) {
  const clamp = db.clamps.find((item) => item.id === clampId);
  if (!clamp) throw new OpError("Clamp record was not found");
  if (!clamp.deviceId) throw new OpError("Set a device ID on this clamp before issuing a device secret");
  const credentials = (db.deviceCredentials ??= {});
  const had = Boolean(credentials[clamp.id]);
  const secret = randomBytes(32).toString("hex");
  credentials[clamp.id] = { secretCiphertext: encryptToken(secret), rotatedAt: now.toISOString() };
  for (const key of Object.keys(db.deviceNonces ?? {})) if (key.startsWith(`${clamp.id}:`)) delete db.deviceNonces![key];
  clamp.deviceSecretSetAt = now.toISOString();
  addLog(db, actorId, clamp.id, had ? "DEVICE_SECRET_ROTATED" : "DEVICE_SECRET_ISSUED",
    `Administrator ${had ? "rotated" : "issued"} the device secret for ${clamp.clampCode} (device ${clamp.deviceId}).${had ? " The previous secret stopped working immediately." : ""}`, now);
  return secret;
}

/**
 * The deployment a device event refers to (mirrors Migration 023): the clamp's newest
 * vehicle record, only while it is live. AVAILABLE or LOCKED needs an unpaid
 * (PENDING / FAILED) payment; PAID_AWAITING_REMOVAL needs PAID. A released clamp
 * returned to AVAILABLE keeps its old PAID record, which is therefore never returned.
 */
function currentDeploymentSummary(db: DatabaseShape, clamp: Clamp) {
  const { vehicle, payment } = currentDeployment(db, clamp.id);
  if (!vehicle || !payment) return null;
  const unpaid = payment.paymentStatus === "PENDING" || payment.paymentStatus === "FAILED";
  const live = ((clamp.status === "AVAILABLE" || clamp.status === "LOCKED") && unpaid)
    || (clamp.status === "PAID_AWAITING_REMOVAL" && payment.paymentStatus === "PAID");
  return live ? { vehicle, payment } : null;
}

const DEVICE_DEBOUNCE_MS = 60 * 1000;
const DEVICE_MAX_SKEW_S = 300;

/**
 * Local-mode counterpart of `ingest_device_event` (Migration 018). Verifies
 * HMAC-SHA256(secret, raw body), timestamp within 5 minutes and a fresh nonce,
 * then records the event. Never changes clamp status.
 */
export function ingestDeviceEvent(db: DatabaseShape, rawBody: string, signature: string, now = new Date()): DeviceIngestResult {
  const reject = (status: DeviceIngestResult["status"]): DeviceIngestResult => ({ status, notify: null });
  if (Buffer.byteLength(rawBody, "utf8") > 4096 || !/^[0-9a-fA-F]{64}$/.test(signature)) return reject("UNAUTHORIZED");
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return reject("INVALID");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return reject("INVALID");

  const clamp = db.clamps.find((item) => item.deviceId && item.deviceId === payload.device_id);
  const credential = clamp ? db.deviceCredentials?.[clamp.id] : undefined;
  const secret = credential ? decryptToken(credential.secretCiphertext) : null;
  if (!clamp || !secret) return reject("UNAUTHORIZED");
  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  if (!sameValue(expected, signature.toLowerCase())) return reject("UNAUTHORIZED");

  const event = payload.event;
  const nonce = payload.nonce;
  const data = (payload.data ?? {}) as Record<string, unknown>;
  if (typeof payload.ts !== "number" || typeof nonce !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(nonce)
    || typeof data !== "object" || Array.isArray(data) || typeof event !== "string" || !(DEVICE_EVENTS as readonly string[]).includes(event)) {
    return reject("INVALID");
  }
  if (Math.abs(now.getTime() / 1000 - payload.ts) > DEVICE_MAX_SKEW_S) return reject("STALE");

  const nonces = (db.deviceNonces ??= {});
  for (const [key, at] of Object.entries(nonces)) if (Date.parse(at) < now.getTime() - 10 * 60 * 1000) delete nonces[key];
  const nonceKey = `${clamp.id}:${nonce}`;
  if (nonces[nonceKey]) return reject("REPLAY");
  nonces[nonceKey] = now.toISOString();

  const stamp = now.toISOString();
  clamp.lastSeenAt = stamp;
  if (typeof data.rssi === "number") clamp.deviceRssi = Math.max(-150, Math.min(0, Math.round(data.rssi)));
  if (typeof data.uptime === "number") clamp.deviceUptimeS = Math.max(0, Math.floor(data.uptime));
  const accepted: DeviceIngestResult = { status: "ACCEPTED", notify: null };

  if (event === "BOOT") {
    clamp.deviceBootedAt = stamp;
    addLog(db, null, clamp.id, "DEVICE_BOOT", `Device ${clamp.deviceId} on ${clamp.clampCode} started and connected.`, now);
    return accepted;
  }
  if (event === "HEARTBEAT") return accepted;

  const current = currentDeploymentSummary(db, clamp);
  if (event === "LOCK") {
    clamp.deviceLockState = "LOCKED";
    clamp.deviceLockChangedAt = stamp;
    if (current && (current.payment.paymentStatus === "PENDING" || current.payment.paymentStatus === "FAILED")) current.vehicle.deviceLockedAt = stamp;
    const note = clamp.status === "LOCKED" ? " Matches the officer LOCK." : current ? " Officer LOCK confirmation is still required." : " No open deployment.";
    addLog(db, null, clamp.id, "DEVICE_LOCK", `Device confirmed the physical lock on ${clamp.clampCode}.${note}`, now);
    return accepted;
  }

  let kind: DeviceNotification["kind"];
  if (event === "UNLOCK") {
    clamp.deviceLockState = "UNLOCKED";
    clamp.deviceLockChangedAt = stamp;
    if (clamp.status === "PAID_AWAITING_REMOVAL") {
      addLog(db, null, clamp.id, "DEVICE_UNLOCK", `Device reported unlock on paid clamp ${clamp.clampCode}. An officer must still record the removal.`, now);
      return accepted;
    }
    kind = "UNAUTHORISED_UNLOCK";
  } else if (event === "TAMPER_VIBRATION") {
    kind = "VIBRATION_DETECTED";
  } else {
    kind = "ASSIST";
  }

  const recent = (at: string) => now.getTime() - Date.parse(at) < DEVICE_DEBOUNCE_MS;
  if (kind === "ASSIST") {
    const requests = (db.assistanceRequests ??= []);
    if (requests.some((item) => item.clampId === clamp.id && recent(item.requestedAt))) return { status: "DEDUPED", notify: null };
    requests.push({ id: randomUUID(), clampId: clamp.id, vehicleRecordId: current?.vehicle.id ?? null, status: "OPEN", requestedAt: stamp, acknowledgedBy: null, acknowledgedAt: null });
    addLog(db, null, clamp.id, "ASSIST_REQUESTED", `Driver pressed the assistance button on ${clamp.clampCode}.`, now);
  } else {
    if (db.tamperAlerts.some((item) => item.clampId === clamp.id && item.alertType === kind && item.source === "HARDWARE" && recent(item.detectedAt))) {
      return { status: "DEDUPED", notify: null };
    }
    db.tamperAlerts.push({
      id: randomUUID(), clampId: clamp.id, alertType: kind, alertStatus: "OPEN", source: "HARDWARE",
      description: kind === "UNAUTHORISED_UNLOCK"
        ? `The device on ${clamp.clampCode} reported an unlock while the clamp was ${clamp.status}. The clamp was not released.`
        : `The vibration sensor on ${clamp.clampCode} detected movement.`,
      telegramNotified: false, telegramError: null, detectedAt: stamp, acknowledgedBy: null, acknowledgedAt: null,
    });
    addLog(db, null, clamp.id, "ALERT_DETECTED", `${kind === "UNAUTHORISED_UNLOCK" ? "Unauthorised unlock" : "Vibration"} received from the device on ${clamp.clampCode}.`, now);
  }

  return { status: "ACCEPTED", notify: deviceNotification(db, kind, clamp, current, stamp) };
}

/** The officer notification for one event: clamp plus its live deployment, read from the database. */
function deviceNotification(db: DatabaseShape, kind: DeviceNotification["kind"], clamp: Clamp,
  current: ReturnType<typeof currentDeploymentSummary>, stamp: string): DeviceNotification {
  return {
    kind,
    clampCode: clamp.clampCode,
    clampStatus: clamp.status,
    deployment: current ? {
      plate: current.vehicle.vehicleRegistration,
      vehicleDetails: current.vehicle.vehicleDetails,
      fineDescription: current.vehicle.fineDescription,
      fineAmount: current.payment.amount,
      parkingNo: current.vehicle.parkingNo ?? null,
      vehicleBrand: current.vehicle.vehicleBrand ?? null,
      vehicleModel: current.vehicle.vehicleModel ?? null,
      vehicleColour: current.vehicle.vehicleColour ?? null,
    } : null,
    occurredAt: stamp,
    telegramEnabled: db.settings.telegramNotificationsEnabled,
  };
}

/** Same limits as `request_driver_assistance` (Migration 024). */
export const DRIVER_ASSIST_WINDOW_MS = 15 * 60 * 1000;
export const DRIVER_ASSIST_LIMITS = { cookie: 3, ip: 10 } as const;
/** While an OPEN request for the clamp is newer than this, another one is not created. */
export const DRIVER_ASSIST_REPEAT_MS = 10 * 60 * 1000;

/**
 * Local-mode counterpart of `request_driver_assistance` (Migration 024): the driver's
 * "Seek for Help". The clamp comes from its fixed QR token (someone at the clamp) or
 * from a plate-verified driver session, never from a typed Clamp ID, and must hold a
 * live deployment. Every call counts against the client's limit. A repeat while an
 * OPEN request is recent is DEDUPED (no new request, no second notification).
 * The result never carries anything the driver has not already proven.
 */
export function requestDriverAssistance(
  db: DatabaseShape,
  input: { clampToken: string | null; sessionToken: string | null; clientKeys: string[] },
  now = new Date(),
): DriverAssistResult {
  const reject = (status: DriverAssistResult["status"]): DriverAssistResult => ({ status, notify: null });
  const keysValid = input.clientKeys.length >= 1 && input.clientKeys.length <= 2
    && input.clientKeys.every((key) => /^[ci]:[0-9a-f]{64}$/.test(key)) && input.clientKeys.some((key) => key.startsWith("c:"));
  const token = input.clampToken ?? input.sessionToken;
  if (!keysValid || (input.clampToken === null) === (input.sessionToken === null) || !token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    return reject("INVALID");
  }

  const limits = (db.driverAssistLimits ??= {});
  let limited = false;
  for (const key of input.clientKeys) {
    const row = limits[key];
    if (!row || Date.parse(row.windowStartedAt) + DRIVER_ASSIST_WINDOW_MS <= now.getTime()) {
      limits[key] = { requests: 1, windowStartedAt: now.toISOString() };
      continue;
    }
    row.requests += 1;
    if (row.requests > (key.startsWith("c:") ? DRIVER_ASSIST_LIMITS.cookie : DRIVER_ASSIST_LIMITS.ip)) limited = true;
  }
  if (limited) return reject("RATE_LIMITED");

  let clamp: Clamp | undefined;
  if (input.clampToken) {
    const hash = hashToken(input.clampToken);
    clamp = db.clamps.find((item) => item.qrTokenHash && sameValue(item.qrTokenHash, hash));
  } else {
    const payment = paymentBySessionToken(db, input.sessionToken!);
    const candidate = payment ? db.clamps.find((item) => item.id === payment.clampId) : undefined;
    // A superseded deployment's session must not reach the clamp's next driver.
    if (candidate && currentDeployment(db, candidate.id).payment?.id === payment!.id) clamp = candidate;
  }
  // A LOCKED clamp whose unpaid fine expired still holds the vehicle: its driver can
  // no longer pay online, so help must stay available.
  const latest = clamp ? currentDeployment(db, clamp.id) : null;
  const current = clamp ? currentDeploymentSummary(db, clamp)
    ?? (clamp.status === "LOCKED" && latest?.vehicle && latest.payment ? { vehicle: latest.vehicle, payment: latest.payment } : null) : null;
  if (!clamp || !current) return reject("UNAVAILABLE");

  const requests = (db.assistanceRequests ??= []);
  if (requests.some((item) => item.clampId === clamp.id
    && ((item.status === "OPEN" && now.getTime() - Date.parse(item.requestedAt) < DRIVER_ASSIST_REPEAT_MS)
      || now.getTime() - Date.parse(item.requestedAt) < DEVICE_DEBOUNCE_MS))) {
    return reject("DEDUPED");
  }
  const stamp = now.toISOString();
  requests.push({ id: randomUUID(), clampId: clamp.id, vehicleRecordId: current.vehicle.id, status: "OPEN", requestedAt: stamp, acknowledgedBy: null, acknowledgedAt: null });
  addLog(db, null, clamp.id, "ASSIST_REQUESTED", `Driver requested help from the payment page for ${clamp.clampCode}.`, now);
  return { status: "ACCEPTED", notify: deviceNotification(db, "ASSIST", clamp, current, stamp) };
}

/** Local-mode counterpart of `acknowledge_assistance_request`. */
export function acknowledgeAssistance(db: DatabaseShape, requestId: string, actorId: string, now = new Date()) {
  const request = db.assistanceRequests?.find((item) => item.id === requestId && item.status === "OPEN");
  if (!request) throw new OpError("Open assistance request was not found");
  request.status = "ACKNOWLEDGED";
  request.acknowledgedBy = actorId;
  request.acknowledgedAt = now.toISOString();
  addLog(db, actorId, request.clampId, "ASSIST_ACKNOWLEDGED", "Staff acknowledged a driver assistance request.", now);
}

export function publicProfile(profile: Profile) {
  const copy = { ...profile };
  delete copy.passwordHash;
  return copy;
}

// ---------------------------------------------------------------------------
// Stripe Checkout, local demo mode (mirrors Migration 019).
// ---------------------------------------------------------------------------

/** The payment a driver session may pay online: unpaid, unexpired, current deployment of a LOCKED clamp. */
function payablePaymentForSession(db: DatabaseShape, sessionToken: string, now: Date) {
  const payment = paymentBySessionToken(db, sessionToken);
  if (!payment || (payment.paymentStatus !== "PENDING" && payment.paymentStatus !== "FAILED")) return null;
  if (Date.parse(payment.expiresAt) <= now.getTime()) return null;
  const clamp = db.clamps.find((item) => item.id === payment.clampId);
  if (!clamp || clamp.status !== "LOCKED" || currentDeployment(db, clamp.id).vehicle?.id !== payment.vehicleRecordId) return null;
  const vehicle = db.vehicleRecords.find((item) => item.id === payment.vehicleRecordId);
  if (!vehicle) return null;
  return { payment, clamp, vehicle };
}

export interface CheckoutContext {
  paymentId: string;
  paymentReference: string;
  amountMinor: number;
  currency: "myr";
  clampCode: string;
  vehicleRegistration: string;
  fineDescription: string;
  openSession: { id: string; url: string; expiresAt: string } | null;
  checkoutStatus: "OPEN" | "PROCESSING" | null;
}

export function checkoutContextLocal(db: DatabaseShape, sessionToken: string, now = new Date()): CheckoutContext | null {
  const found = payablePaymentForSession(db, sessionToken, now);
  if (!found) return null;
  const { payment, clamp, vehicle } = found;
  const open = Boolean(payment.stripeCheckoutSessionId && payment.stripeCheckoutUrl && payment.stripeCheckoutExpiresAt
    && Date.parse(payment.stripeCheckoutExpiresAt) > now.getTime() + 2 * 60 * 1000);
  return {
    paymentId: payment.id, paymentReference: payment.paymentReference, amountMinor: Math.round(payment.amount * 100), currency: "myr",
    clampCode: clamp.clampCode, vehicleRegistration: vehicle.vehicleRegistration, fineDescription: vehicle.fineDescription,
    openSession: open ? { id: payment.stripeCheckoutSessionId!, url: payment.stripeCheckoutUrl!, expiresAt: payment.stripeCheckoutExpiresAt! } : null,
    checkoutStatus: payment.stripeCheckoutStatus ?? null,
  };
}

export function recordCheckoutLocal(db: DatabaseShape, sessionToken: string, session: { id: string; url: string; expiresAt: string }, now = new Date()) {
  if (!/^cs_[A-Za-z0-9_]{8,200}$/.test(session.id) || !/^https?:\/\//.test(session.url) || Date.parse(session.expiresAt) <= now.getTime()) {
    throw new OpError("Checkout session details are invalid");
  }
  const found = payablePaymentForSession(db, sessionToken, now);
  if (!found) throw new OpError("Payment session cannot be settled");
  found.payment.stripeCheckoutSessionId = session.id;
  found.payment.stripeCheckoutUrl = session.url;
  found.payment.stripeCheckoutExpiresAt = session.expiresAt;
  found.payment.stripeCheckoutStatus = "OPEN";
  addLog(db, null, found.clamp.id, "CHECKOUT_STARTED", `Driver opened Stripe Checkout for ${found.payment.paymentReference}.`, now);
}

export function checkoutStateLocal(db: DatabaseShape, sessionToken: string, now = new Date()): CheckoutState {
  const payment = paymentBySessionToken(db, sessionToken);
  if (!payment) return "INVALID";
  if (payment.paymentStatus === "PAID") return "PAID";
  if (payment.paymentStatus === "FAILED" && !payment.stripeCheckoutSessionId) return "FAILED";
  if (payment.stripeCheckoutStatus === "PROCESSING") return "PROCESSING";
  if (payment.paymentStatus === "EXPIRED" || Date.parse(payment.expiresAt) <= now.getTime()) return "EXPIRED";
  return "PENDING";
}

const STRIPE_EVENT_TYPES = ["checkout.session.completed", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed", "checkout.session.expired"];

/** Local-mode counterpart of `apply_stripe_event`: idempotent; PAID only when paid and amount + MYR match. */
export function applyStripeEventLocal(db: DatabaseShape, input: StripeEventInput, now = new Date()): StripeEventOutcome {
  const events = (db.stripeEvents ??= {});
  if (events[input.eventId]) return "DUPLICATE";
  const outcome = ((): StripeEventOutcome => {
    if (!STRIPE_EVENT_TYPES.includes(input.eventType)) return "IGNORED";
    const payment = db.payments.find((item) => item.id === input.paymentId);
    if (!payment) return "UNKNOWN_PAYMENT";
    const clamp = db.clamps.find((item) => item.id === payment.clampId);
    const clearSession = () => {
      payment.stripeCheckoutSessionId = null;
      payment.stripeCheckoutUrl = null;
      payment.stripeCheckoutExpiresAt = null;
      payment.stripeCheckoutStatus = null;
    };
    const ended = input.eventType === "checkout.session.expired" || input.eventType === "checkout.session.async_payment_failed";
    if (ended && payment.stripeCheckoutSessionId !== input.checkoutSessionId) return "STALE_SESSION";
    if (input.eventType === "checkout.session.expired") {
      if (payment.paymentStatus !== "PAID") clearSession();
      return "EXPIRED";
    }
    if (input.eventType === "checkout.session.async_payment_failed") {
      if (payment.paymentStatus === "PAID") return "ALREADY_PAID";
      if (payment.paymentStatus === "PENDING") payment.paymentStatus = "FAILED";
      clearSession();
      addLog(db, null, payment.clampId, "PAYMENT_FAILED", `Stripe payment for ${payment.paymentReference} failed. The clamp stays Locked; the driver can try again.`, now);
      return "FAILED";
    }
    if (payment.paymentStatus === "PAID" && input.sessionPaymentStatus === "paid" && input.paymentIntent !== (payment.stripeReference ?? null)) {
      addLog(db, null, payment.clampId, "PAYMENT_DUPLICATE",
        `Duplicate Stripe payment ${input.paymentIntent ?? "unknown"} (${input.amountTotal ?? "?"} ${(input.currency || "?").toUpperCase()}, session ${input.checkoutSessionId ?? "?"}) for ${payment.paymentReference}, which was already paid by ${payment.stripeReference ?? "a simulated payment"}. Refund it in Stripe.`, now);
      return "DUPLICATE_PAYMENT";
    }
    if (payment.paymentStatus === "PAID") return "ALREADY_PAID";
    if (input.sessionPaymentStatus !== "paid") {
      payment.stripeCheckoutStatus = "PROCESSING";
      return "PROCESSING";
    }
    if (input.amountTotal !== Math.round(payment.amount * 100) || (input.currency || "").toLowerCase() !== "myr"
      || !/^pi_[A-Za-z0-9_]{6,200}$/.test(input.paymentIntent || "") || !/^[0-9a-f]{64}$/.test(input.receiptTokenHash) || !input.receiptTokenCiphertext
      || (payment.paymentStatus !== "PENDING" && payment.paymentStatus !== "FAILED")) {
      addLog(db, null, payment.clampId, "PAYMENT_MISMATCH",
        `Stripe reported ${input.amountTotal ?? "?"} ${(input.currency || "?").toUpperCase()} for ${payment.paymentReference} (${payment.paymentStatus}), which does not match the recorded RM ${payment.amount.toFixed(2)}. Not marked paid; review and refund in Stripe.`, now);
      return "MISMATCH";
    }
    payment.paymentStatus = "PAID";
    payment.paidAt = now.toISOString();
    payment.simulated = false;
    payment.paymentMethod = input.paymentMethod;
    payment.stripeReference = input.paymentIntent;
    payment.stripeCheckoutStatus = null;
    payment.receiptNumber = nextCode(db.payments.map((item) => item.receiptNumber || ""), `CE-${klYear(now)}-`);
    payment.receiptTokenHash = input.receiptTokenHash;
    payment.receiptTokenCiphertext = input.receiptTokenCiphertext;
    if (clamp?.status === "LOCKED") {
      clamp.status = "PAID_AWAITING_REMOVAL";
      clamp.updatedAt = now.toISOString();
    }
    addLog(db, null, payment.clampId, "PAYMENT_PAID", `Stripe payment ${input.paymentIntent} (RM ${payment.amount.toFixed(2)}) verified for ${payment.paymentReference}. Status is Paid — awaiting removal. No unlock command was sent.`, now);
    return "PAID";
  })();
  events[input.eventId] = outcome;
  return outcome;
}
