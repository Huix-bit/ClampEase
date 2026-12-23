import "server-only";
import bcrypt from "bcryptjs";
import { randomUUID } from "crypto";
import { decryptToken, hashToken, newToken } from "@/lib/crypto";
import { todayInKualaLumpur } from "@/lib/format";
import type { DatabaseShape, Payment, Profile } from "@/lib/types";
import { addClamp, confirmRemoval, deployClamp, failSimulatedPayment, paymentForVehicle, sampleFineTypes, savePayer, completeSimulatedPayment, latestVehicle, recordLock } from "@/lib/db/logic";

export const DEMO_PASSWORD = "ClampEase#2026";

const AMIRAH = "a1111111-1111-4111-8111-111111111111";
const DANIEL = "a2222222-2222-4222-8222-222222222222";
const NURUL = "a3333333-3333-4333-8333-333333333333";

function daysAgo(days: number) {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

function profile(id: string, fullName: string, email: string, role: Profile["role"], passwordHash: string, createdAt: string): Profile {
  return {
    id,
    fullName,
    email,
    role,
    passwordHash,
    notifyTelegram: true,
    createdAt,
    updatedAt: createdAt,
  };
}

export async function createSeed() {
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const createdAt = daysAgo(30).toISOString();
  const db: DatabaseShape = {
    profiles: [
      profile(AMIRAH, "Amirah Hassan", "admin123@gmail.com", "ADMIN", passwordHash, createdAt),
      profile(DANIEL, "Daniel Wong", "daniel.wong@clampease.test", "OFFICER", passwordHash, createdAt),
      profile(NURUL, "Nurul Izzati", "nurul.izzati@clampease.test", "OFFICER", passwordHash, createdAt),
    ],
    clamps: [],
    vehicleRecords: [],
    payments: [],
    tamperAlerts: [],
    activityLogs: [],
    settings: { telegramNotificationsEnabled: true },
    fineTypes: sampleFineTypes(daysAgo(30)),
  };

  // The ADMIN registers the clamp inventory; OFFICERs deploy clamps with a fine type.
  const inventory: Array<[code: string, deviceId: string | null]> = [
    ["CE-CLP-001", "ESP32-DEMO-01"], ["CE-CLP-002", "ESP32-DEMO-02"], ["CE-CLP-003", null], ["CE-CLP-004", null],
    ["CE-CLP-005", "ESP32-DEMO-05"], ["CE-CLP-006", null], ["CE-CLP-007", null], ["CE-CLP-008", "ESP32-DEMO-08"],
  ];
  for (const [code, deviceId] of inventory) addClamp(db, AMIRAH, code, deviceId, daysAgo(30));

  // Structured vehicle fields (Migration 021); an empty details summary is filled from them.
  const deployments = [
    { code: "CE-CLP-001", plate: "ABC 1234", parking: "A-03", brand: "Perodua", model: "Myvi", colour: "Silver", fine: "NO-PARKING", officer: DANIEL, when: daysAgo(0) },
    { code: "CE-CLP-002", plate: "BKD 9081", parking: "A-11", brand: "Honda", model: "City", colour: "White", fine: "EMERGENCY", officer: DANIEL, when: daysAgo(1) },
    { code: "CE-CLP-003", plate: "JHR 5520", parking: "", brand: "Proton", model: "Saga", colour: "Red", fine: "OVERSTAY", officer: NURUL, when: daysAgo(6) },
    { code: "CE-CLP-005", plate: "QTR 4412", parking: "B-12", brand: "Toyota", model: "Vios", colour: "Black", fine: "DOUBLE-PARK", officer: DANIEL, when: daysAgo(2) },
    { code: "CE-CLP-006", plate: "VBH 3309", parking: "C-02", brand: "Mazda", model: "3", colour: "Blue", fine: "BUS-LANE", officer: NURUL, when: daysAgo(3) },
    { code: "CE-CLP-007", plate: "KLM 7781", parking: "", brand: "Nissan", model: "Almera", colour: "Grey", fine: "NO-PARKING", officer: NURUL, when: daysAgo(20) },
  ];

  for (const item of deployments) {
    const clamp = db.clamps.find((record) => record.clampCode === item.code);
    const fineType = db.fineTypes?.find((record) => record.code === item.fine);
    if (!clamp || !fineType) continue;
    deployClamp(db, {
      clampId: clamp.id,
      fineTypeId: fineType.id,
      vehicleRegistration: item.plate,
      vehicleDetails: "",
      parkingNo: item.parking,
      vehicleBrand: item.brand,
      vehicleModel: item.model,
      vehicleColour: item.colour,
      deploymentDate: todayInKualaLumpur(item.when),
    }, item.officer, item.when);
    recordLock(db, clamp.id, item.officer, "officer", new Date(item.when.getTime() + 15 * 60 * 1000));
  }

  // Seed-only stand-in for a plate-matched driver session (Migration 017 issues none at deployment).
  const seedSession = (payment: Payment) => {
    const token = newToken();
    payment.sessionTokenHash = hashToken(token);
    return token;
  };

  const paid = (code: string, payer: { fullName: string; phone: string; email: string }, when: Date) => {
    const clamp = db.clamps.find((record) => record.clampCode === code);
    if (!clamp) return;
    const vehicle = latestVehicle(db, clamp.id);
    const payment = vehicle ? paymentForVehicle(db, vehicle.id) : null;
    if (!payment) return;
    const token = seedSession(payment);
    savePayer(db, token, payer, when);
    completeSimulatedPayment(db, token, when);
  };

  paid("CE-CLP-002", { fullName: "Siti Aminah", phone: "0123456789", email: "siti.aminah@example.com" }, daysAgo(1));
  paid("CE-CLP-003", { fullName: "Hafiz Rahman", phone: "0198765432", email: "hafiz.rahman@example.com" }, daysAgo(5));
  const released = db.clamps.find((record) => record.clampCode === "CE-CLP-003");
  if (released) confirmRemoval(db, released.id, NURUL, daysAgo(4));

  const failedClamp = db.clamps.find((record) => record.clampCode === "CE-CLP-006");
  const failedVehicle = failedClamp ? latestVehicle(db, failedClamp.id) : null;
  const failedPayment = failedVehicle ? paymentForVehicle(db, failedVehicle.id) : null;
  const failedToken = failedPayment ? seedSession(failedPayment) : null;
  if (failedToken) {
    savePayer(db, failedToken, { fullName: "Lim Wei Jian", phone: "0162233445", email: "" }, daysAgo(3));
    failSimulatedPayment(db, failedToken, daysAgo(3));
  }

  const expiredClamp = db.clamps.find((record) => record.clampCode === "CE-CLP-007");
  const expiredVehicle = expiredClamp ? latestVehicle(db, expiredClamp.id) : null;
  const expiredPayment = expiredVehicle ? paymentForVehicle(db, expiredVehicle.id) : null;
  if (expiredPayment && expiredClamp) {
    expiredPayment.expiresAt = daysAgo(1).toISOString();
    expiredPayment.paymentStatus = "EXPIRED";
    db.activityLogs.push({
      id: randomUUID(),
      userId: null,
      clampId: expiredClamp.id,
      action: "PAYMENT_EXPIRED",
      description: `Payment session ${expiredPayment.paymentReference} expired before payment.`,
      createdAt: daysAgo(1).toISOString(),
    });
  }

  const sampleClamp = db.clamps.find((record) => record.clampCode === "CE-CLP-005");
  if (sampleClamp) {
    db.tamperAlerts.push({
      id: randomUUID(),
      clampId: sampleClamp.id,
      alertType: "VIBRATION_DETECTED",
      description: "Sample record for portal demonstration. This was not received from the ESP32.",
      alertStatus: "OPEN",
      source: "SAMPLE",
      telegramNotified: false,
      telegramError: "Sample data is not sent to Telegram.",
      detectedAt: daysAgo(2).toISOString(),
      acknowledgedBy: null,
      acknowledgedAt: null,
    });
    db.activityLogs.push({
      id: randomUUID(),
      userId: null,
      clampId: sampleClamp.id,
      action: "ALERT_DETECTED",
      description: `Sample vibration alert created for ${sampleClamp.clampCode}. This is not a live hardware event.`,
      createdAt: daysAgo(2).toISOString(),
    });
  }

  const demoClamp = db.clamps.find((record) => record.clampCode === "CE-CLP-001");
  // The demo link is the clamp's fixed driver QR; the driver then enters the plate.
  const demoToken = demoClamp?.qrTokenCiphertext ? decryptToken(demoClamp.qrTokenCiphertext) : null;
  return { db, demoToken, demoPlate: "ABC 1234", demoClamp: "CE-CLP-001" };
}
