// node --test scripts/test-app-url.mjs
//
// Compiles the real src/lib/format.ts with the project's TypeScript and checks that
// hosted QR labels and driver links never use localhost or a laptop LAN address.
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
const build = mkdtempSync(path.join(tmpdir(), "clampease-app-url-"));
after(() => rmSync(build, { recursive: true, force: true }));

const source = readFileSync(path.join(root, "src/lib/format.ts"), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
writeFileSync(path.join(build, "format.cjs"), outputText);
const { appUrl } = require(path.join(build, "format.cjs"));

const KEYS = ["NEXT_PUBLIC_APP_URL", "VERCEL_ENV", "VERCEL_URL", "VERCEL_BRANCH_URL", "VERCEL_PROJECT_PRODUCTION_URL"];
function withEnv(values, run) {
  const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  for (const key of KEYS) delete process.env[key];
  Object.assign(process.env, values);
  try { return run(); } finally {
    for (const key of KEYS) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
  }
}

test("local development keeps the localhost default", () => {
  assert.equal(withEnv({}, appUrl), "http://localhost:3000");
});

test("a laptop LAN demo keeps its LAN address off Vercel", () => {
  assert.equal(withEnv({ NEXT_PUBLIC_APP_URL: "http://10.41.226.2:3300/" }, appUrl), "http://10.41.226.2:3300");
});

test("an explicit public domain always wins", () => {
  assert.equal(withEnv({ NEXT_PUBLIC_APP_URL: "https://clamp-ease.vercel.app", VERCEL_ENV: "preview", VERCEL_BRANCH_URL: "x.vercel.app" }, appUrl), "https://clamp-ease.vercel.app");
});

test("Vercel Preview ignores localhost and uses the stable branch URL", () => {
  assert.equal(withEnv({ NEXT_PUBLIC_APP_URL: "http://localhost:3000", VERCEL_ENV: "preview", VERCEL_BRANCH_URL: "clamp-ease-git-team-testing.vercel.app", VERCEL_URL: "clamp-ease-abc123.vercel.app" }, appUrl), "https://clamp-ease-git-team-testing.vercel.app");
});

test("Vercel Preview ignores a LAN address and falls back to the deployment URL", () => {
  for (const lan of ["http://192.168.1.20:3000", "http://172.20.0.5:3000", "http://127.0.0.1:3000"]) {
    assert.equal(withEnv({ NEXT_PUBLIC_APP_URL: lan, VERCEL_ENV: "preview", VERCEL_URL: "clamp-ease-abc123.vercel.app" }, appUrl), "https://clamp-ease-abc123.vercel.app");
  }
});

test("Vercel Production with no app URL uses the production domain", () => {
  assert.equal(withEnv({ VERCEL_ENV: "production", VERCEL_PROJECT_PRODUCTION_URL: "clamp-ease.vercel.app", VERCEL_URL: "clamp-ease-abc123.vercel.app" }, appUrl), "https://clamp-ease.vercel.app");
});
