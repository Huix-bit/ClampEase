#!/usr/bin/env node
// Unit tests for the Telegram device notification (src/lib/telegram.ts).
//
//   npm run test:telegram
//
// Compiles the real telegram.ts and format.ts with the project's TypeScript into a
// temporary folder, then checks the exact message text and the send rules. fetch is
// replaced by a stub that records the call: nothing is ever sent to Telegram, and
// all vehicle values below are dummy data.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const ts = require(path.join(root, "node_modules", "typescript"));

const build = mkdtempSync(path.join(tmpdir(), "clampease-telegram-test-"));
after(() => rmSync(build, { recursive: true, force: true }));
for (const [source, target] of [["src/lib/telegram.ts", "telegram.cjs"], ["src/lib/format.ts", "format.cjs"]]) {
  const { outputText } = ts.transpileModule(readFileSync(path.join(root, source), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  writeFileSync(path.join(build, target), outputText.replace(/require\("server-only"\);?/, "").replace('require("@/lib/format")', 'require("./format.cjs")'));
}
const { deviceNotificationText, sendDeviceTelegram } = require(path.join(build, "telegram.cjs"));

const OCCURRED_AT = "2026-12-16T06:30:00.000Z"; // 14:30 in Asia/Kuala_Lumpur
const DEPLOYMENT = {
  plate: "VAB 1234", vehicleDetails: "Perodua Myvi, white", fineDescription: "Illegal Parking", fineAmount: 100,
  parkingNo: "A-05", vehicleBrand: "Perodua", vehicleModel: "Myvi", vehicleColour: "White",
};
const event = (overrides) => ({
  kind: "VIBRATION_DETECTED", clampCode: "CE-CLP-TEST-001", clampStatus: "LOCKED",
  deployment: DEPLOYMENT, occurredAt: OCCURRED_AT, telegramEnabled: true, ...overrides,
});
const lines = (text) => text.split("\n");

test("VIBRATION_DETECTED with a deployment matches the final format exactly", () => {
  assert.equal(deviceNotificationText(event({})), [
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
    "Fine: Illegal Parking · RM 100.00",
    "Time: 16 Dec 2026, 14:30",
    "",
    "Check the clamp on site. The device never releases a clamp.",
  ].join("\n"));
});

test("VIBRATION_DETECTED with no active deployment matches the final format exactly", () => {
  assert.equal(deviceNotificationText(event({ clampStatus: "AVAILABLE", deployment: null })), [
    "🚨 WARNING! VANDALISM / VIBRATION DETECTED",
    "━━━━━━━━━━━━━━━",
    "",
    "🆔 Clamp ID: CE-CLP-TEST-001",
    "Clamp status: AVAILABLE",
    "Deployment: none active",
    "",
    "🅿️ Parking No.: Not provided",
    "🔢 Vehicle Plate: Not provided",
    "🚗 Car Brand: Not provided",
    "🚘 Car Model: Not provided",
    "🎨 Vehicle Colour: Not provided",
    "",
    "Time: 16 Dec 2026, 14:30",
    "",
    "Check the clamp on site. The device never releases a clamp.",
  ].join("\n"));
});

test("ASSIST keeps its title and uses the same layout as VIBRATION_DETECTED", () => {
  const assist = lines(deviceNotificationText(event({ kind: "ASSIST" })));
  const vibration = lines(deviceNotificationText(event({})));
  assert.equal(assist[0], "ClampEase: driver requested assistance");
  assert.equal(assist.at(-1), "Contact the driver at the clamp.");
  assert.deepEqual(assist.slice(1, -1), vibration.slice(1, -1));
});

test("ASSIST with no active deployment has no Fine line and all five fields", () => {
  const text = deviceNotificationText(event({ kind: "ASSIST", clampStatus: "AVAILABLE", deployment: null }));
  assert.match(text, /\nDeployment: none active\n/);
  assert.doesNotMatch(text, /Fine:/);
  assert.equal(lines(text).filter((line) => line.endsWith(": Not provided")).length, 5);
});

test("missing, null, undefined, empty and whitespace-only values show Not provided", () => {
  const text = deviceNotificationText(event({
    clampCode: "  ",
    deployment: { ...DEPLOYMENT, parkingNo: null, plate: "", vehicleBrand: undefined, vehicleModel: "   ", vehicleColour: "\t" },
  }));
  for (const label of ["🆔 Clamp ID", "🅿️ Parking No.", "🔢 Vehicle Plate", "🚗 Car Brand", "🚘 Car Model", "🎨 Vehicle Colour"]) {
    assert.ok(lines(text).includes(`${label}: Not provided`), `${label} should be Not provided`);
  }
  assert.match(text, /\nFine: Illegal Parking · RM 100\.00\n/, "a deployment still shows its fine");
});

test("legacy deployments (no brand, model or colour) add their vehicle_details line", () => {
  const legacy = { ...DEPLOYMENT, parkingNo: null, vehicleBrand: null, vehicleModel: null, vehicleColour: null, vehicleDetails: "Silver hatchback" };
  const text = lines(deviceNotificationText(event({ deployment: legacy })));
  assert.equal(text[text.indexOf("🎨 Vehicle Colour: Not provided") + 1], "Vehicle details: Silver hatchback");
  assert.doesNotMatch(deviceNotificationText(event({})), /Vehicle details:/, "structured deployments do not repeat the summary");
  assert.doesNotMatch(deviceNotificationText(event({ deployment: { ...legacy, vehicleDetails: "  " } })), /Vehicle details:/);
});

test("clamp status underscores become spaces", () => {
  assert.match(deviceNotificationText(event({ clampStatus: "PAID_AWAITING_REMOVAL" })), /\nClamp status: PAID AWAITING REMOVAL\n/);
});

// --- sendDeviceTelegram: server-side credentials, Settings switch, Production base URL ---

const ENV_KEYS = ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "TELEGRAM_API_BASE", "VERCEL_ENV"];
async function send(env, input) {
  const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  for (const key of ENV_KEYS) delete process.env[key];
  Object.assign(process.env, env);
  try {
    return { result: await sendDeviceTelegram(input), calls };
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of ENV_KEYS) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
  }
}
const FAKE = { TELEGRAM_BOT_TOKEN: "test-token", TELEGRAM_CHAT_ID: "test-chat", TELEGRAM_API_BASE: "http://127.0.0.1:9/" };

test("Telegram turned off in Settings sends nothing", async () => {
  const { result, calls } = await send(FAKE, event({ telegramEnabled: false }));
  assert.equal(result.notified, false);
  assert.equal(calls.length, 0);
});

test("missing server credentials send nothing", async () => {
  const { result, calls } = await send({ TELEGRAM_CHAT_ID: "test-chat" }, event({}));
  assert.equal(result.notified, false);
  assert.equal(calls.length, 0);
});

test("ASSIST and VIBRATION_DETECTED are sent with the common builder's text", async () => {
  for (const kind of ["ASSIST", "VIBRATION_DETECTED"]) {
    const input = event({ kind });
    const { result, calls } = await send(FAKE, input);
    assert.equal(result.notified, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "http://127.0.0.1:9/bottest-token/sendMessage");
    assert.deepEqual(calls[0].body, { chat_id: "test-chat", text: deviceNotificationText(input) });
  }
});

test("on Vercel Production TELEGRAM_API_BASE is ignored", async () => {
  const { calls } = await send({ ...FAKE, VERCEL_ENV: "production" }, event({}));
  assert.equal(calls[0].url, "https://api.telegram.org/bottest-token/sendMessage");
});
