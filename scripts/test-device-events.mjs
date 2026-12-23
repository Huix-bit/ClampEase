#!/usr/bin/env node
// Lifecycle tests for signed device events -> Telegram text, in local demo logic.
//
//   npm run test:device
//
// Transpiles the real src/lib/**/*.ts with the project's TypeScript into a temporary
// folder, then drives src/lib/db/logic.ts (the local-mode mirror of Migrations
// 018 / 021 / 023) on an in-memory database: deploy -> officer LOCK -> device events
// -> paid -> removal -> return to service -> redeploy. Nothing is written to
// data/store.json, no network is used (fetch is stubbed), and all vehicle values
// are dummy data. Also checks the firmware source never talks to Telegram.
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const ts = require(path.join(root, "node_modules", "typescript"));

// --- Build: every src/lib file to CommonJS, "@/lib/x" rewritten to the built file. ---
const build = mkdtempSync(path.join(tmpdir(), "clampease-device-test-"));
after(() => rmSync(build, { recursive: true, force: true }));
const libRoot = path.join(root, "src", "lib");
function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : entry.name.endsWith(".ts") ? [full] : [];
  });
}
for (const file of walk(libRoot)) {
  const relative = path.relative(libRoot, file).replace(/\.ts$/, ".cjs");
  const target = path.join(build, relative);
  mkdirSync(path.dirname(target), { recursive: true });
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  const code = outputText
    .replace(/require\("server-only"\);?/g, "")
    .replace(/require\("@\/lib\/([^"]+)"\)/g, (_m, spec) => `require(${JSON.stringify(path.join(build, `${spec}.cjs`))})`);
  writeFileSync(target, code);
}
// Local-mode token encryption needs a key; this dummy value exists only in this process.
process.env.AUTH_SECRET = randomBytes(24).toString("hex");
const logic = require(path.join(build, "db", "logic.cjs"));
const crypto = require(path.join(build, "crypto.cjs"));
const { deviceNotificationText, sendDeviceTelegram } = require(path.join(build, "telegram.cjs"));

// --- Fixtures ---
const NOW = new Date("2026-12-16T06:30:00.000Z"); // 14:30 in Asia/Kuala_Lumpur
const ADMIN = "a0000000-0000-4000-8000-000000000001";
const OFFICER = "a0000000-0000-4000-8000-000000000002";
const DEVICE_ID = "ESP32-CLAMP-TEST-001";
const at = (minutes) => new Date(NOW.getTime() + minutes * 60 * 1000);
const kl = (date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur" }).format(date);

function emptyDb() {
  const stamp = at(-24 * 60).toISOString();
  const person = (id, fullName, role) => ({ id, fullName, email: `${role.toLowerCase()}@clampease.test`, role, notifyTelegram: true, createdAt: stamp, updatedAt: stamp });
  return {
    profiles: [person(ADMIN, "Test Admin", "ADMIN"), person(OFFICER, "Test Officer", "OFFICER")],
    clamps: [], vehicleRecords: [], payments: [], tamperAlerts: [], activityLogs: [],
    settings: { telegramNotificationsEnabled: true },
    fineTypes: logic.sampleFineTypes(at(-24 * 60)),
  };
}

/** A clamp registered by ADMIN with the test device ID and an issued secret. */
function setup() {
  const db = emptyDb();
  const clampId = logic.addClamp(db, ADMIN, "CE-CLP-TEST-001", DEVICE_ID, at(-600))?.id
    ?? db.clamps.find((clamp) => clamp.clampCode === "CE-CLP-TEST-001").id;
  const secret = logic.rotateDeviceSecret(db, ADMIN, clampId, at(-590));
  return { db, clampId, secret };
}

const fine = (db, code = "NO-PARKING") => db.fineTypes.find((item) => item.code === code);
function deploy(db, clampId, vehicle, minutes) {
  logic.deployClamp(db, {
    clampId, fineTypeId: fine(db).id, vehicleRegistration: vehicle.plate, vehicleDetails: vehicle.details ?? "",
    parkingNo: vehicle.parkingNo ?? "", vehicleBrand: vehicle.brand, vehicleModel: vehicle.model, vehicleColour: vehicle.colour,
    deploymentDate: kl(at(minutes)),
  }, OFFICER, at(minutes));
  logic.recordLock(db, clampId, OFFICER, "officer", at(minutes + 1));
}

/** Same path as the seed: a plate-matched driver session pays (local demo settlement). */
function pay(db, clampId, minutes) {
  const vehicle = logic.latestVehicle(db, clampId);
  const payment = logic.paymentForVehicle(db, vehicle.id);
  const token = crypto.newToken();
  payment.sessionTokenHash = crypto.hashToken(token);
  logic.savePayer(db, token, { fullName: "Test Driver", phone: "0123456789", email: "" }, at(minutes));
  logic.completeSimulatedPayment(db, token, at(minutes));
}

let nonceCounter = 0;
/** Signs like the firmware: X-Signature = hex HMAC-SHA256(secret, raw body). */
function signed(secret, event, { minutes = 0, deviceId = DEVICE_ID, nonce, data = {} } = {}) {
  const body = JSON.stringify({ device_id: deviceId, event, ts: Math.floor(at(minutes).getTime() / 1000), nonce: nonce ?? `testnonce${String(++nonceCounter).padStart(6, "0")}`, data });
  return { body, signature: createHmac("sha256", secret).update(body, "utf8").digest("hex"), now: at(minutes) };
}
const ingest = (db, request) => logic.ingestDeviceEvent(db, request.body, request.signature, request.now);

const MYVI = { plate: "VAB 1234", parkingNo: "A-05", brand: "Perodua", model: "Myvi", colour: "White" };
const CITY = { plate: "WXY 9876", parkingNo: "B-07", brand: "Honda", model: "City", colour: "Grey" };

const EXPECTED_VIBRATION = [
  "🚨 WARNING! VANDALISM / VIBRATION DETECTED",
  "━━━━━━━━━━━━━━━",
  "",
  "🆔 Clamp ID: CE-CLP-TEST-001",
  "Clamp status: LOCKED",
  "",
  "🅿️ Parking No.: A-05",
  "🔢 Vehicle Plate: VAB 1234",
  "🚗 Car Brand: Perodua",
  "🚘 Car Model: Myvi",
  "🎨 Vehicle Colour: White",
  "",
  "Fine: Parking in a no-parking zone or on a double yellow line · RM 100.00",
  "Time: 16 Dec 2026, 14:30",
  "",
  "Check the clamp on site. The device never releases a clamp.",
].join("\n");

// --- 1-3: exact title and all five fields, from a real deployment ---
test("1/3. VIBRATION from a locked, deployed clamp gives the exact final message", () => {
  const { db, clampId, secret } = setup();
  deploy(db, clampId, MYVI, -30);
  const result = ingest(db, signed(secret, "TAMPER_VIBRATION", { data: { deviation: 3.1 } }));
  assert.equal(result.status, "ACCEPTED");
  assert.equal(result.notify.kind, "VIBRATION_DETECTED");
  assert.equal(deviceNotificationText(result.notify), EXPECTED_VIBRATION);
  assert.equal(db.tamperAlerts.length, 1, "the alert is recorded");
});

test("2. ASSIST keeps its title, same fields, and records an assistance request", () => {
  const { db, clampId, secret } = setup();
  deploy(db, clampId, MYVI, -30);
  const result = ingest(db, signed(secret, "ASSIST", { data: { held_ms: 3000 } }));
  const lines = deviceNotificationText(result.notify).split("\n");
  assert.equal(lines[0], "ClampEase: driver requested assistance");
  assert.equal(lines.at(-1), "Contact the driver at the clamp.");
  assert.deepEqual(lines.slice(1, -1), EXPECTED_VIBRATION.split("\n").slice(1, -1));
  assert.equal(db.assistanceRequests.length, 1);
});

// --- 4-5: missing values and legacy deployments ---
test("4. a deployment without a parking no. shows Not provided for it only", () => {
  const { db, clampId, secret } = setup();
  deploy(db, clampId, { ...MYVI, parkingNo: "" }, -30);
  const text = deviceNotificationText(ingest(db, signed(secret, "TAMPER_VIBRATION")).notify);
  assert.match(text, /\n🅿️ Parking No\.: Not provided\n/);
  assert.match(text, /\n🔢 Vehicle Plate: VAB 1234\n/);
});

test("5. a legacy deployment (no brand/model/colour) adds its vehicle_details line", () => {
  const { db, clampId, secret } = setup();
  deploy(db, clampId, { ...MYVI, details: "Silver hatchback" }, -30);
  const record = logic.latestVehicle(db, clampId);
  delete record.parkingNo; delete record.vehicleBrand; delete record.vehicleModel; delete record.vehicleColour; // as before Migration 021
  const lines = deviceNotificationText(ingest(db, signed(secret, "TAMPER_VIBRATION")).notify).split("\n");
  for (const label of ["🅿️ Parking No.", "🚗 Car Brand", "🚘 Car Model", "🎨 Vehicle Colour"]) assert.ok(lines.includes(`${label}: Not provided`), label);
  assert.equal(lines[lines.indexOf("🎨 Vehicle Colour: Not provided") + 1], "Vehicle details: Silver hatchback");
});

// --- 6-7, 13: no deployment, released clamp, redeployment ---
test("6. a clamp that was never deployed: Deployment: none active, no Fine line", () => {
  const { db, secret } = setup();
  const text = deviceNotificationText(ingest(db, signed(secret, "TAMPER_VIBRATION")).notify);
  assert.match(text, /\nClamp status: AVAILABLE\nDeployment: none active\n/);
  assert.equal(text.split("\n").filter((line) => line.endsWith(": Not provided")).length, 5);
  assert.doesNotMatch(text, /Fine:/);
});

test("7. after payment, removal and return to service the old vehicle is never shown", () => {
  const { db, clampId, secret } = setup();
  deploy(db, clampId, MYVI, -120);
  pay(db, clampId, -90);
  const paid = deviceNotificationText(ingest(db, signed(secret, "ASSIST", { minutes: -89 })).notify);
  assert.match(paid, /\nClamp status: PAID AWAITING REMOVAL\n/, "still live while awaiting removal");
  assert.match(paid, /VAB 1234/);
  logic.confirmRemoval(db, clampId, OFFICER, at(-60));
  const released = deviceNotificationText(ingest(db, signed(secret, "TAMPER_VIBRATION", { minutes: -59 })).notify);
  assert.match(released, /\nClamp status: RELEASED\nDeployment: none active\n/);
  logic.markAvailable(db, clampId, OFFICER, at(-30));
  for (const event of ["TAMPER_VIBRATION", "ASSIST"]) {
    const result = ingest(db, signed(secret, event, { minutes: -10 }));
    const text = deviceNotificationText(result.notify);
    assert.match(text, /\nClamp status: AVAILABLE\nDeployment: none active\n/, event);
    for (const old of ["VAB 1234", "Perodua", "Myvi", "A-05"]) assert.doesNotMatch(text, new RegExp(old), `${event} must not name ${old}`);
  }
  assert.equal(db.assistanceRequests.at(-1).vehicleRecordId, null, "the ASSIST request is not linked to the old vehicle");
});

test("13. redeploying with a new vehicle shows only the new vehicle", () => {
  const { db, clampId, secret } = setup();
  deploy(db, clampId, MYVI, -240);
  pay(db, clampId, -200);
  logic.confirmRemoval(db, clampId, OFFICER, at(-180));
  logic.markAvailable(db, clampId, OFFICER, at(-170));
  deploy(db, clampId, CITY, -30);
  const text = deviceNotificationText(ingest(db, signed(secret, "TAMPER_VIBRATION")).notify);
  for (const line of ["🅿️ Parking No.: B-07", "🔢 Vehicle Plate: WXY 9876", "🚗 Car Brand: Honda", "🚘 Car Model: City", "🎨 Vehicle Colour: Grey"]) assert.ok(text.includes(line), line);
  assert.doesNotMatch(text, /VAB 1234|Perodua|Myvi/);
});

// --- 8-9: Settings switch; the event is recorded either way ---
async function deliver(notify) {
  const original = globalThis.fetch;
  const saved = { ...process.env };
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), body: JSON.parse(init.body) }); return new Response("{\"ok\":true}", { status: 200 }); };
  Object.assign(process.env, { TELEGRAM_BOT_TOKEN: "test-token", TELEGRAM_CHAT_ID: "test-chat", TELEGRAM_API_BASE: "http://127.0.0.1:9" });
  delete process.env.VERCEL_ENV;
  try { return { result: await sendDeviceTelegram(notify), calls }; } finally {
    globalThis.fetch = original;
    for (const key of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "TELEGRAM_API_BASE", "VERCEL_ENV"]) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
  }
}

test("8. Telegram turned off: alert still recorded, nothing sent", async () => {
  const { db, clampId, secret } = setup();
  deploy(db, clampId, MYVI, -30);
  logic.updateSystemSettings(db, ADMIN, false, at(-5));
  const result = ingest(db, signed(secret, "TAMPER_VIBRATION"));
  assert.equal(result.status, "ACCEPTED");
  assert.equal(db.tamperAlerts.length, 1);
  const { result: sent, calls } = await deliver(result.notify);
  assert.equal(sent.notified, false);
  assert.equal(calls.length, 0);
});

test("9. Telegram turned on: one message with the builder's text", async () => {
  const { db, clampId, secret } = setup();
  deploy(db, clampId, MYVI, -30);
  const result = ingest(db, signed(secret, "TAMPER_VIBRATION"));
  const { result: sent, calls } = await deliver(result.notify);
  assert.equal(sent.notified, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.text, EXPECTED_VIBRATION);
});

// --- 10-12: duplicates, bad signature, unknown device ---
test("10. duplicates: a reused nonce is REPLAY; a second alert within 60 s is DEDUPED", () => {
  const { db, clampId, secret } = setup();
  deploy(db, clampId, MYVI, -30);
  const first = signed(secret, "TAMPER_VIBRATION", { nonce: "fixednonce0001" });
  assert.equal(ingest(db, first).status, "ACCEPTED");
  assert.equal(ingest(db, first).status, "REPLAY");
  const again = ingest(db, signed(secret, "TAMPER_VIBRATION", { minutes: 0.5 }));
  assert.equal(again.status, "DEDUPED");
  assert.equal(again.notify, null, "no second Telegram message");
  assert.equal(db.tamperAlerts.length, 1);
});

test("11. a wrong HMAC signature is UNAUTHORIZED and records nothing", () => {
  const { db, clampId } = setup();
  deploy(db, clampId, MYVI, -30);
  const result = ingest(db, signed(randomBytes(32).toString("hex"), "TAMPER_VIBRATION"));
  assert.equal(result.status, "UNAUTHORIZED");
  assert.equal(result.notify, null);
  assert.equal(db.tamperAlerts.length, 0);
});

test("12. an unknown device ID is UNAUTHORIZED (same answer as a bad signature)", () => {
  const { db, secret } = setup();
  const result = ingest(db, signed(secret, "ASSIST", { deviceId: "ESP32-NOT-REGISTERED" }));
  assert.equal(result.status, "UNAUTHORIZED");
  assert.equal((db.assistanceRequests ?? []).length, 0);
});

test("stale timestamp (> 5 min) is STALE", () => {
  const { db, secret } = setup();
  const request = signed(secret, "HEARTBEAT", { minutes: -10 });
  assert.equal(logic.ingestDeviceEvent(db, request.body, request.signature, NOW).status, "STALE");
});

// --- Firmware contract (static source check; nothing is compiled or uploaded here) ---
test("firmware never contacts Telegram, holds no vehicle data, posts only to the HTTPS endpoint", () => {
  const ino = readFileSync(path.join(root, "firmware", "ClampEase", "ClampEase.ino"), "utf8");
  const code = ino.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(code, /telegram|api\.telegram\.org|BOT_TOKEN|CHAT_ID/i);
  assert.doesNotMatch(code, /plate|vehicle_brand|vehicle_model|vehicle_colour|parking_no|vehicle_details/i);
  assert.match(ino, /#define API_URL "https:\/\/clamp-ease\.vercel\.app\/api\/device\/event"/);
  assert.doesNotMatch(code, /WiFiClient\s+\w+;|http:\/\//, "no plain-HTTP client");
  assert.match(code, /setCACert\(ROOT_CA_BUNDLE\)/);
  assert.match(ino, /#define CLAMPEASE_ENABLE_BUZZER 0/, "silent testing mode is the default");
  for (const event of ["BOOT", "HEARTBEAT", "LOCK", "UNLOCK", "TAMPER_VIBRATION", "ASSIST"]) assert.match(code, new RegExp(`queueEvent\\("${event}"`), event);
});
