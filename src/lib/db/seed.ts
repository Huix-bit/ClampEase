import "server-only";
import bcrypt from "bcryptjs";
import { randomUUID } from "crypto";
import { decryptToken } from "@/lib/crypto";
import { todayInKualaLumpur } from "@/lib/format";
import type { DatabaseShape, Profile } from "@/lib/types";
import { confirmRemoval, failSimulatedPayment, paymentForVehicle, registerDeployment, savePayer, completeSimulatedPayment, latestVehicle, recordLock } from "@/lib/db/logic";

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
      profile(AMIRAH, "Amirah Hassan", "amirah.hassan@clampease.test", "ADMIN", passwordHash, createdAt),
      profile(DANIEL, "Daniel Wong", "daniel.wong@clampease.test", "OFFICER", passwordHash, createdAt),
      profile(NURUL, "Nurul Izzati", "nurul.izzati@clampease.test", "OFFICER", passwordHash, createdAt),
    ],
    clamps: [
      {
        id: "c4000000-0000-4000-8000-000000000004",
        clampCode: "CE-CLP-004",
        status: "AVAILABLE",
        deviceId: null,
        releasedBy: null,
        releasedAt: null,
        createdAt,
        updatedAt: createdAt,
      },
    ],
    vehicleRecords: [],
    payments: [],
    tamperAlerts: [],
    activityLogs: [],
    settings: { telegramNotificationsEnabled: true },
  };

  const deployments = [
    { code: "CE-CLP-001", plate: "ABC 1234", details: "Perodua Myvi, silver", fine: "Parking in a no-parking zone", amount: 80, officer: AMIRAH, when: daysAgo(0), deviceId: "ESP32-DEMO-01", lock: true },
    { code: "CE-CLP-002", plate: "BKD 9081", details: "Honda City, white", fine: "Obstructing an emergency access", amount: 150, officer: DANIEL, when: daysAgo(1), deviceId: "ESP32-DEMO-02", lock: true },
    { code: "CE-CLP-003", plate: "JHR 5520", details: "Proton Saga, red", fine: "Parking after the allowed time", amount: 50, officer: NURUL, when: daysAgo(6), deviceId: "", lock: true },
    { code: "CE-CLP-005", plate: "QTR 4412", details: "Toyota Vios, black", fine: "Parking beyond a marked bay", amount: 100, officer: DANIEL, when: daysAgo(2), deviceId: "ESP32-DEMO-05", lock: true },
    { code: "CE-CLP-006", plate: "VBH 3309", details: "Mazda 3, blue", fine: "Stopping in a bus lane", amount: 60, officer: AMIRAH, when: daysAgo(3), deviceId: "", lock: true },
    { code: "CE-CLP-007", plate: "KLM 7781", details: "Nissan Almera, grey", fine: "Parking on a yellow line", amount: 120, officer: NURUL, when: daysAgo(20), deviceId: "", lock: true },
  ];

  for (const item of deployments) {
    registerDeployment(db, {
      clampCode: item.code,
      vehicleRegistration: item.plate,
      vehicleDetails: item.details,
      fineDescription: item.fine,
      fineAmount: item.amount,
      deploymentDate: todayInKualaLumpur(item.when),
      officerId: item.officer,
      deviceId: item.deviceId,
    }, item.officer, item.when);
    const clamp = db.clamps.find((record) => record.clampCode === item.code);
    if (clamp && item.lock) recordLock(db, clamp.id, item.officer, "officer", new Date(item.when.getTime() + 15 * 60 * 1000));
  }

  const paid = (code: string, payer: { fullName: string; phone: string; email: string }, when: Date) => {
    const clamp = db.clamps.find((record) => record.clampCode === code);
    if (!clamp) return;
    const vehicle = latestVehicle(db, clamp.id);
    const payment = vehicle ? paymentForVehicle(db, vehicle.id) : null;
    if (!payment) return;
    const token = decryptToken(payment.tokenCiphertext);
    if (!token) return;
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
  const failedToken = failedPayment ? decryptToken(failedPayment.tokenCiphertext) : null;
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
  const demoVehicle = demoClamp ? latestVehicle(db, demoClamp.id) : null;
  const demoPayment = demoVehicle ? paymentForVehicle(db, demoVehicle.id) : null;
  const demoToken = demoPayment ? decryptToken(demoPayment.tokenCiphertext) : null;
  return { db, demoToken, demoPlate: "ABC 1234", demoClamp: "CE-CLP-001" };
}
