#!/usr/bin/env node
// Local presentation server reachable from a phone on the same Wi-Fi.
//
//   npm run dev:lan                  detect the laptop's Wi-Fi IPv4, port 3000
//   npm run dev:lan -- --ip 10.1.2.3 use this address instead of detecting it
//   npm run dev:lan -- --port 3100   another port
//
// It sets NEXT_PUBLIC_APP_URL to http://<LAN IP>:<port> for this run only, so QR
// labels and driver links point at the laptop instead of localhost, and binds Next.js
// to 0.0.0.0. It also forces CLAMPEASE_AUTH_MODE=local: the LAN demo always uses the
// local JSON store (data/store.json), never Hosted Supabase. Nothing is written to
// .env.local. The address changes with every network, so start it again after
// switching Wi-Fi. Do not use this on an untrusted network.
import os from "node:os";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};
const port = Number(option("port") || process.env.PORT || 3000);

function isPrivate(ip) {
  const [a, b] = ip.split(".").map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** Wi-Fi first; virtual adapters (VMware, VirtualBox, Hyper-V, WSL, Docker) never. */
function detectLanAddress() {
  const virtual = /vmware|vmnet|virtualbox|vbox|hyper-v|vethernet|wsl|docker|loopback|bluetooth|tailscale|zerotier/i;
  const candidates = [];
  for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
    if (virtual.test(name)) continue;
    for (const address of addresses || []) {
      if (address.family !== "IPv4" || address.internal || !isPrivate(address.address)) continue;
      // VirtualBox host-only adapters show up as "Ethernet N" with 192.168.56.x.
      if (address.address.startsWith("192.168.56.")) continue;
      candidates.push({ name, ip: address.address, wifi: /wi-?fi|wlan|wireless/i.test(name) });
    }
  }
  candidates.sort((left, right) => Number(right.wifi) - Number(left.wifi));
  return candidates;
}

const forced = option("ip");
const candidates = detectLanAddress();
const ip = forced || candidates[0]?.ip;
if (!ip) {
  console.error("[dev:lan] No private Wi-Fi IPv4 address found. Connect to Wi-Fi, or pass --ip <address>.");
  process.exit(1);
}
if (!isPrivate(ip)) {
  console.error(`[dev:lan] ${ip} is not a private LAN address. Refusing to serve the demo on it.`);
  process.exit(1);
}

const appUrl = `http://${ip}:${port}`;
console.log(`[dev:lan] Interfaces: ${candidates.map((item) => `${item.name}=${item.ip}`).join(", ") || "none detected"}`);
console.log(`[dev:lan] Data mode : local (data/store.json)`);
console.log(`[dev:lan] QR base   : ${appUrl}`);
console.log(`[dev:lan] Open on the phone (same Wi-Fi): ${appUrl}`);

const require = createRequire(import.meta.url);
const nextBin = require.resolve("next/dist/bin/next");
const child = spawn(process.execPath, [nextBin, "dev", "-H", "0.0.0.0", "-p", String(port)], {
  stdio: "inherit",
  env: { ...process.env, NEXT_PUBLIC_APP_URL: appUrl, CLAMPEASE_AUTH_MODE: "local", CLAMPEASE_LAN_HOST: ip },
});
child.on("exit", (code) => process.exit(code ?? 0));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
