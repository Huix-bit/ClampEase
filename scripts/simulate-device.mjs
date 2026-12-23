#!/usr/bin/env node
// Simulates the ClampEase ESP32: signs events exactly like the firmware and POSTs
// them to /api/device/event. The device secret is read from the DEVICE_SECRET
// environment variable so it never appears in shell history or process lists.
//
//   DEVICE_SECRET=<64 hex> node scripts/simulate-device.mjs --device ESP32-DEMO-01 HEARTBEAT
//   DEVICE_SECRET=... node scripts/simulate-device.mjs --url http://localhost:3000/api/device/event --device ESP32-DEMO-01 all
//
// Options:
//   --url <url>          endpoint (default http://localhost:3000/api/device/event)
//   --device <id>        device_id (required)
//   --data '<json>'      data object (default per event)
//   --ts-offset <sec>    shift the timestamp (e.g. -400 to test staleness)
//   --nonce <value>      fixed nonce (to test replay); default random
//   --bad-signature      sign with a wrong key
//   --json               print one JSON line per request
// Events: BOOT HEARTBEAT LOCK UNLOCK TAMPER_VIBRATION ASSIST, or "all".
import { createHmac, randomBytes } from "node:crypto";

const EVENTS = ["BOOT", "HEARTBEAT", "LOCK", "UNLOCK", "TAMPER_VIBRATION", "ASSIST"];
const DEFAULT_DATA = {
  BOOT: () => ({ rssi: -58, uptime: 2, fw: "sim-1.0" }),
  HEARTBEAT: () => ({ rssi: -60 - Math.floor(Math.random() * 10), uptime: Math.floor(process.uptime()) + 60 }),
  LOCK: () => ({}),
  UNLOCK: () => ({}),
  TAMPER_VIBRATION: () => ({ deviation: 3.4 }),
  ASSIST: () => ({ held_ms: 3000 }),
};

function parseArgs(argv) {
  const options = { url: "http://localhost:3000/api/device/event", events: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--url") options.url = argv[++i];
    else if (arg === "--device") options.device = argv[++i];
    else if (arg === "--data") options.data = JSON.parse(argv[++i]);
    else if (arg === "--ts-offset") options.tsOffset = Number(argv[++i]);
    else if (arg === "--nonce") options.nonce = argv[++i];
    else if (arg === "--bad-signature") options.badSignature = true;
    else if (arg === "--json") options.json = true;
    else if (arg === "all") options.events.push(...EVENTS);
    else if (EVENTS.includes(arg)) options.events.push(arg);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}

/** Builds the exact body bytes the firmware sends and their HMAC-SHA256 signature. */
export function signEvent({ device, event, secret, data, tsOffset = 0, nonce }) {
  const body = JSON.stringify({
    device_id: device,
    event,
    ts: Math.floor(Date.now() / 1000) + tsOffset,
    nonce: nonce || randomBytes(12).toString("hex"),
    data: data ?? DEFAULT_DATA[event](),
  });
  const signature = createHmac("sha256", secret).update(body, "utf8").digest("hex");
  return { body, signature };
}

export async function sendEvent(options, event) {
  const secret = options.badSignature ? randomBytes(32).toString("hex") : options.secret;
  const { body, signature } = signEvent({ device: options.device, event, secret, data: options.data, tsOffset: options.tsOffset, nonce: options.nonce });
  const response = await fetch(options.url, { method: "POST", headers: { "Content-Type": "application/json", "X-Signature": signature }, body });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { event, http: response.status, body: json ?? text };
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, "/")}` || process.argv[1]?.endsWith("simulate-device.mjs")) {
  const options = parseArgs(process.argv.slice(2));
  options.secret = process.env.DEVICE_SECRET?.trim();
  if (!options.device || !options.events.length) {
    console.error("Usage: DEVICE_SECRET=<hex> node scripts/simulate-device.mjs --device <id> <EVENT...|all>");
    process.exit(2);
  }
  if (!options.badSignature && !/^[0-9a-f]{64}$/i.test(options.secret || "")) {
    console.error("Set DEVICE_SECRET to the 64-hex secret issued in Clamp inventory > Device.");
    process.exit(2);
  }
  let failed = false;
  for (const event of options.events) {
    const result = await sendEvent(options, event);
    if (result.http >= 400) failed = true;
    console.log(options.json ? JSON.stringify(result) : `${event.padEnd(17)} HTTP ${result.http}  ${JSON.stringify(result.body)}`);
  }
  // Set the exit code instead of calling process.exit(): on Node 24 / Windows an immediate
  // exit after fetch() can abort with a libuv assertion (seen as exit code 127).
  process.exitCode = failed ? 1 : 0;
}
