#!/usr/bin/env node
// Targeted tests for the pre-presentation UAT fixes (UAT-03, UAT-06, UAT-08, UAT-11).
//
//   npm run test:uat
//
// Transpiles the real src/lib/**/*.ts with the project's TypeScript into a temporary
// folder and drives src/lib/db/logic.ts on an in-memory database. Nothing is written
// to data/store.json and no network is used. The UI checks read the component sources.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const ts = require(path.join(root, "node_modules", "typescript"));

// --- Build: every src/lib file to CommonJS, "@/lib/x" rewritten to the built file. ---
const build = mkdtempSync(path.join(tmpdir(), "clampease-uat-test-"));
after(() => rmSync(build, { recursive: true, force: true }));
const libRoot = path.join(root, "src", "lib");
function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : entry.name.endsWith(".ts") ? [full] : [];
  });
}
for (const file of walk(libRoot)) {
  const target = path.join(build, path.relative(libRoot, file).replace(/\.ts$/, ".cjs"));
  mkdirSync(path.dirname(target), { recursive: true });
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  const code = outputText
    .replace(/require\("server-only"\);?/g, "")
    .replace(/require\("react"\)/g, `require(${JSON.stringify(path.join(root, "node_modules", "react"))})`)
    .replace(/require\("@\/lib\/([^"]+)"\)/g, (_m, spec) => `require(${JSON.stringify(path.join(build, `${spec}.cjs`))})`);
  writeFileSync(target, code);
}
// Local-mode token encryption needs a key; this dummy value exists only in this process.
process.env.AUTH_SECRET = randomBytes(24).toString("hex");
const logic = require(path.join(build, "db", "logic.cjs"));
const crypto = require(path.join(build, "crypto.cjs"));

// --- Fixtures (dummy data only) ---
const NOW = new Date("2026-12-22T02:00:00.000Z");
const ADMIN = "a0000000-0000-4000-8000-000000000001";
const OFFICER = "a0000000-0000-4000-8000-000000000002";
const at = (minutes) => new Date(NOW.getTime() + minutes * 60 * 1000);
const kl = (date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur" }).format(date);

function setup() {
  const stamp = at(-24 * 60).toISOString();
  const person = (id, fullName, role) => ({ id, fullName, email: `${role.toLowerCase()}@clampease.test`, role, notifyTelegram: true, createdAt: stamp, updatedAt: stamp });
  const db = {
    profiles: [person(ADMIN, "Test Admin", "ADMIN"), person(OFFICER, "Test Officer", "OFFICER")],
    clamps: [], vehicleRecords: [], payments: [], tamperAlerts: [], activityLogs: [],
    settings: { telegramNotificationsEnabled: false },
    fineTypes: logic.sampleFineTypes(at(-24 * 60)),
  };
  const clampId = logic.addClamp(db, ADMIN, "CE-UAT-001", null, at(-600));
  return { db, clampId, clamp: () => db.clamps.find((item) => item.id === clampId) };
}
function deploy(db, clampId, plate, minutes) {
  logic.deployClamp(db, {
    clampId, fineTypeId: db.fineTypes.find((item) => item.code === "NO-PARKING").id,
    vehicleRegistration: plate, vehicleDetails: "", parkingNo: "T-01",
    vehicleBrand: "Testbrand", vehicleModel: "Demo", vehicleColour: "Grey", deploymentDate: kl(at(minutes)),
  }, OFFICER, at(minutes));
}
function pay(db, clampId, minutes) {
  const payment = logic.paymentForVehicle(db, logic.latestVehicle(db, clampId).id);
  const token = crypto.newToken();
  payment.sessionTokenHash = crypto.hashToken(token);
  logic.savePayer(db, token, { fullName: "Test Driver", phone: "0123456789", email: "" }, at(minutes));
  logic.completeSimulatedPayment(db, token, at(minutes));
}
const plateShown = (db, clamp) => logic.presentedDeployment(db, clamp).vehicle?.vehicleRegistration ?? null;

describe("UAT-08: a clamp returned to service presents no current deployment", () => {
  test("full lifecycle: shown while live, hidden after return to service, history kept", () => {
    const { db, clampId, clamp } = setup();
    assert.equal(plateShown(db, clamp()), null, "new inventory clamp has no deployment");

    deploy(db, clampId, "TST 1001", 0);
    assert.equal(clamp().status, "AVAILABLE");
    assert.equal(plateShown(db, clamp()), "TST 1001", "deployed, LOCK pending: still current");

    logic.recordLock(db, clampId, OFFICER, "officer", at(1));
    assert.equal(plateShown(db, clamp()), "TST 1001", "LOCKED: current");

    pay(db, clampId, 5);
    assert.equal(clamp().status, "PAID_AWAITING_REMOVAL");
    assert.equal(plateShown(db, clamp()), "TST 1001", "paid, awaiting removal: current");

    logic.confirmRemoval(db, clampId, OFFICER, at(10));
    assert.equal(clamp().status, "RELEASED");
    assert.equal(plateShown(db, clamp()), "TST 1001", "RELEASED: last deployment still shown until returned to service");

    const paymentBefore = structuredClone(db.payments[0]);
    const vehicleBefore = structuredClone(db.vehicleRecords[0]);
    logic.markAvailable(db, clampId, OFFICER, at(15));
    assert.equal(clamp().status, "AVAILABLE");
    const presented = logic.presentedDeployment(db, clamp());
    assert.equal(presented.vehicle, null, "returned to service: no current vehicle");
    assert.equal(presented.payment, null, "returned to service: no current payment");

    // History and the lifecycle rules are untouched.
    assert.deepEqual(db.payments[0], paymentBefore, "paid payment record unchanged");
    assert.deepEqual(db.vehicleRecords[0], vehicleBefore, "vehicle record unchanged");
    assert.equal(db.payments[0].paymentStatus, "PAID");
    assert.ok(db.payments[0].receiptTokenHash, "receipt kept");
    assert.equal(logic.currentDeployment(db, clampId).vehicle.vehicleRegistration, "TST 1001", "currentDeployment (used by the rules) is unchanged");
  });

  test("redeploying a returned clamp presents the new vehicle", () => {
    const { db, clampId, clamp } = setup();
    deploy(db, clampId, "TST 2001", 0); logic.recordLock(db, clampId, OFFICER, "officer", at(1));
    pay(db, clampId, 5); logic.confirmRemoval(db, clampId, OFFICER, at(10)); logic.markAvailable(db, clampId, OFFICER, at(15));
    deploy(db, clampId, "TST 2002", 20);
    assert.equal(plateShown(db, clamp()), "TST 2002");
    assert.equal(logic.presentedDeployment(db, clamp()).payment.paymentStatus, "PENDING");
    assert.equal(db.vehicleRecords.length, 2, "both deployments kept");
  });

  test("an AVAILABLE clamp whose unlocked deployment expired presents nothing", () => {
    const { db, clampId, clamp } = setup();
    deploy(db, clampId, "TST 3001", 0);
    const payment = db.payments[0];
    payment.expiresAt = at(-1).toISOString();
    logic.expirePaymentIfNeeded(db, payment, at(30));
    assert.equal(payment.paymentStatus, "EXPIRED");
    assert.equal(plateShown(db, clamp()), null);
  });

  test("a LOCKED clamp keeps its vehicle even after the payment expired", () => {
    const { db, clampId, clamp } = setup();
    deploy(db, clampId, "TST 4001", 0); logic.recordLock(db, clampId, OFFICER, "officer", at(1));
    const payment = db.payments[0];
    payment.expiresAt = at(-1).toISOString();
    logic.expirePaymentIfNeeded(db, payment, at(30));
    assert.equal(plateShown(db, clamp()), "TST 4001", "the vehicle is still clamped");
  });

  test("clamp list and clamp details use the presented deployment", () => {
    const queries = readFileSync(path.join(root, "src", "lib", "queries.ts"), "utf8");
    assert.match(queries, /function clampRow[\s\S]{0,200}presentedDeployment\(db, clamp\)/);
    assert.match(queries, /export async function clampDetail[\s\S]{0,400}presentedDeployment\(db, clamp\)/);
  });
});

const source = (...parts) => readFileSync(path.join(root, "src", "app", ...parts), "utf8");
const inputTag = (code, name) => {
  // Up to the self-closing "/>": attribute handlers contain "=>", so ">" cannot end the tag.
  const match = code.match(new RegExp(`<input(?:(?!/>)[\\s\\S])*?name="${name}"(?:(?!/>)[\\s\\S])*/>`));
  assert.ok(match, `input ${name} exists`);
  return match[0];
};

describe("UAT-03: form values survive a server validation error", () => {
  test("submitWithoutReset prevents the native submit and dispatches the same FormData", () => {
    const { submitWithoutReset } = require(path.join(build, "form-submit.cjs"));
    const RealFormData = globalThis.FormData;
    const built = [];
    globalThis.FormData = class { constructor(form, submitter) { this.form = form; this.submitter = submitter; built.push(this); } };
    try {
      const form = { id: "form" };
      const submitter = { name: "outcome", value: "paid" };
      let prevented = false;
      const received = [];
      submitWithoutReset((formData) => received.push(formData))({ preventDefault: () => { prevented = true; }, currentTarget: form, nativeEvent: { submitter } });
      assert.equal(prevented, true, "native submit (and React's automatic reset) is prevented");
      assert.equal(received.length, 1, "action dispatched once");
      assert.equal(received[0], built[0]);
      assert.equal(received[0].form, form, "FormData built from the submitted form");
      assert.equal(received[0].submitter, submitter, "clicked submit button is included");
    } finally {
      globalThis.FormData = RealFormData;
    }
  });

  for (const [label, parts, handler] of [
    ["DeploymentForm", ["admin", "clamps", "DeploymentForm.tsx"], "submit"],
    ["FpxBankList", ["pay", "FpxBankList.tsx"], "formAction"],
    ["SimulatedPaymentForm", ["pay", "SimulatedPaymentForm.tsx"], "formAction"],
  ]) {
    test(`${label} submits without the automatic reset and keeps its no-JS action`, () => {
      const code = source(...parts);
      assert.match(code, /import \{ submitWithoutReset \} from "@\/lib\/form-submit";/);
      assert.match(code, new RegExp(`<form action=\\{${handler}\\} onSubmit=\\{submitWithoutReset\\(${handler}\\)\\}`));
    });
  }

  test("DeploymentForm: every submitted field is controlled", () => {
    const code = source("admin", "clamps", "DeploymentForm.tsx");
    for (const name of ["parkingNo", "vehicleRegistration", "vehicleBrand", "vehicleModel", "vehicleColour", "vehicleDetails", "deploymentDate"]) {
      const tag = inputTag(code, name);
      assert.doesNotMatch(tag, /defaultValue=/, `${name} is not uncontrolled`);
      assert.match(tag, /value=\{/, `${name} has a controlled value`);
      assert.match(tag, /onChange=/, `${name} has an onChange`);
    }
    // Validation attributes are unchanged.
    assert.match(inputTag(code, "vehicleRegistration"), /maxLength=\{20\}[\s\S]*required/);
    assert.match(inputTag(code, "deploymentDate"), /type="date"[\s\S]*required/);
    assert.match(inputTag(code, "parkingNo"), /maxLength=\{VEHICLE_FIELD_LIMITS\.parkingNo\}/);
    assert.doesNotMatch(inputTag(code, "parkingNo"), /required/, "Parking no. stays optional");
  });

  for (const file of ["FpxBankList.tsx", "SimulatedPaymentForm.tsx"]) {
    test(`${file}: payer fields are controlled and keep their validation`, () => {
      const code = source("pay", file);
      for (const name of ["fullName", "phone", "email"]) {
        const tag = inputTag(code, name);
        assert.doesNotMatch(tag, /defaultValue=/, `${name} is not uncontrolled`);
        assert.match(tag, /value=\{details\.\w+\}/, `${name} has a controlled value`);
      }
      assert.match(inputTag(code, "fullName"), /maxLength=\{80\} required/);
      assert.match(inputTag(code, "phone"), /type="tel"[\s\S]*maxLength=\{20\} required/);
      assert.doesNotMatch(inputTag(code, "email"), /required/, "email stays optional");
      if (file === "FpxBankList.tsx") {
        const radio = inputTag(code, "bank");
        assert.doesNotMatch(radio, /defaultChecked/);
        assert.match(radio, /checked=\{bank === index\}/);
      }
    });
  }
});

describe("UAT-06: Device management link on the clamp record", () => {
  test("ADMIN-only link to the existing device route", () => {
    const code = source("admin", "clamps", "[id]", "page.tsx");
    assert.match(code, /const isAdmin = officer\.role === "ADMIN";/);
    assert.match(code, /\{isAdmin && <Link className="small-action details-link device-link" href=\{`\/admin\/clamps\/\$\{detail\.clamp\.id\}\/device`\}>/);
    // The route it points to still refuses non-ADMIN staff on the server.
    assert.match(source("admin", "clamps", "[id]", "device", "page.tsx"), /if \(officer\.role !== "ADMIN"\) notFound\(\);/);
  });
});

describe("UAT-11: Officer deployment button label", () => {
  test("the new-deployment submit button reads Deploy clamp", () => {
    const code = source("admin", "clamps", "DeploymentForm.tsx");
    assert.match(code, /editing \? "Save changes" : "Deploy clamp"/);
    assert.doesNotMatch(code, /Register clamp/);
  });
});

// --- E2E fixes (team testing release) ---------------------------------------------------
const libSource = (...parts) => readFileSync(path.join(root, "src", "lib", ...parts), "utf8");
const migration024 = () => {
  const dir = path.join(root, "supabase", "migrations");
  const file = readdirSync(dir).find((name) => /^\d{8}002400_.*\.sql$/.test(name));
  assert.ok(file, "Migration 024 exists");
  return readFileSync(path.join(dir, file), "utf8");
};
const COOKIE_KEY = `c:${"a".repeat(64)}`;
const IP_KEY = `i:${"b".repeat(64)}`;
const qrToken = (clamp) => crypto.decryptToken(clamp.qrTokenCiphertext);

describe("E2E High 1: no deployment date after today in Kuala Lumpur", () => {
  const input = (db, clampId, deploymentDate) => ({
    clampId, fineTypeId: db.fineTypes.find((item) => item.code === "NO-PARKING").id,
    vehicleRegistration: "TST 5001", vehicleDetails: "", parkingNo: "", vehicleBrand: "Testbrand", vehicleModel: "Demo", vehicleColour: "Grey", deploymentDate,
  });

  test("deploy rejects tomorrow and accepts today and earlier", () => {
    const { db, clampId } = setup();
    assert.throws(() => logic.deployClamp(db, input(db, clampId, "2026-12-23"), OFFICER, NOW), /cannot be in the future/);
    assert.throws(() => logic.deployClamp(db, input(db, clampId, "2027-01-01"), OFFICER, NOW), /cannot be in the future/);
    assert.equal(db.vehicleRecords.length, 0, "nothing recorded for a rejected date");
    logic.deployClamp(db, input(db, clampId, "2026-12-22"), OFFICER, NOW);
    assert.equal(db.vehicleRecords[0].deploymentDate, "2026-12-22");
  });

  test("'today' is the Kuala Lumpur date, not the UTC date", () => {
    const { db, clampId } = setup();
    const klMorning = new Date("2026-12-22T16:30:00.000Z"); // 00:30 on 23 Dec in Kuala Lumpur
    logic.deployClamp(db, input(db, clampId, "2026-12-23"), OFFICER, klMorning);
    assert.equal(db.vehicleRecords[0].deploymentDate, "2026-12-23");
  });

  test("editing a deployment rejects a future date and keeps the stored one", () => {
    const { db, clampId } = setup();
    deploy(db, clampId, "TST 5002", 0);
    const before = db.vehicleRecords[0].deploymentDate;
    assert.throws(() => logic.updateDeployment(db, clampId, input(db, clampId, "2026-12-30"), OFFICER, NOW), /cannot be in the future/);
    assert.equal(db.vehicleRecords[0].deploymentDate, before);
  });

  test("the date input has a max, the form action checks both modes, Migration 024 checks both RPCs", () => {
    const form = source("admin", "clamps", "DeploymentForm.tsx");
    assert.match(inputTag(form, "deploymentDate"), /max=\{maxDate\}/);
    assert.match(form, /useState\(\(\) => todayInKualaLumpur\(\)\)/);
    assert.match(libSource("actions", "clamps.ts"), /deploymentDate > todayInKualaLumpur\(\)[\s\S]{0,80}cannot be in the future/);
    const sql = migration024();
    const check = /if p_deployment_date > \(pg_catalog\.now\(\) at time zone 'Asia\/Kuala_Lumpur'\)::date then\s+raise exception 'The deployment date cannot be in the future' using errcode = '22023';/g;
    assert.equal(sql.match(check)?.length, 2, "deploy_clamp and update_deployment_details");
    assert.match(sql, /create or replace function public\.deploy_clamp\(\s+p_clamp_id uuid, p_fine_type_id uuid, p_registration text, p_vehicle_details text, p_deployment_date date,\s+p_parking_no text default null/);
    assert.doesNotMatch(sql, /drop function public\.(deploy_clamp|update_deployment_details)/, "same signature: replaced, not dropped");
    assert.match(sql, /grant execute on function public\.deploy_clamp\(uuid, uuid, text, text, date, text, text, text, text\) to authenticated;/);
    assert.match(libSource("supabase", "rpc.ts"), /"The deployment date cannot be in the future",/);
  });
});

describe("E2E High 2: an unreadable receipt token is reported as unavailable", () => {
  test("a receipt token that no longer decrypts gives no link; a valid one still does", () => {
    const { db, clampId } = setup();
    deploy(db, clampId, "TST 6001", 0); logic.recordLock(db, clampId, OFFICER, "officer", at(1));
    const session = crypto.newToken();
    logic.paymentForVehicle(db, logic.latestVehicle(db, clampId).id).sessionTokenHash = crypto.hashToken(session);
    logic.savePayer(db, session, { fullName: "Test Driver", phone: "0123456789", email: "" }, at(2));
    logic.completeSimulatedPayment(db, session, at(2));
    const payment = db.payments[0];
    const token = logic.driverReceiptToken(db, session);
    assert.match(token, /^[A-Za-z0-9_-]{43}$/, "new receipt decrypts");
    assert.equal(payment.receiptTokenHash, crypto.hashToken(token));

    const stored = payment.receiptTokenCiphertext;
    payment.receiptTokenCiphertext = crypto.encryptToken("x").replace(/^.{4}/, "AAAA"); // as if encrypted under another key
    assert.equal(logic.driverReceiptToken(db, session), null);
    assert.equal(payment.receiptTokenHash, crypto.hashToken(token), "the stored receipt is not reissued");
    payment.receiptTokenCiphertext = stored;
    assert.equal(logic.driverReceiptToken(db, session), token);
  });

  test("local mode says 'Receipt unavailable' and never 'being prepared'", () => {
    const driver = libSource("driver.ts");
    assert.match(driver, /export const RECEIPT_UNAVAILABLE = "Receipt unavailable\. Please contact the officer\.";/);
    assert.match(driver, /export function receiptMayStillArrive\(\) \{\s+return dataMode\(\) === "supabase";/);
    for (const parts of [["pay", "session", "page.tsx"], ["pay", "session", "return", "page.tsx"]]) {
      const code = source(...parts);
      assert.match(code, /RECEIPT_UNAVAILABLE/, parts.join("/"));
      for (const line of code.split("\n").filter((text) => text.includes("being prepared"))) {
        assert.match(line, /receiptMayStillArrive\(\)|^\s+\? <p>Your receipt is being prepared/, `${parts.join("/")}: "being prepared" only when the receipt may still arrive`);
      }
    }
  });
});

describe("E2E Medium 1: Parking No. in the verified driver's fine summary", () => {
  test("the deployment keeps the parking no. (upper case) and the driver context returns it", () => {
    const { db, clampId } = setup();
    logic.deployClamp(db, {
      clampId, fineTypeId: db.fineTypes.find((item) => item.code === "NO-PARKING").id, vehicleRegistration: "TST 7001", vehicleDetails: "",
      parkingNo: " b-12 ", vehicleBrand: "Testbrand", vehicleModel: "Demo", vehicleColour: "Grey", deploymentDate: kl(NOW),
    }, OFFICER, NOW);
    assert.equal(db.vehicleRecords[0].parkingNo, "B-12");
    const queries = libSource("queries.ts");
    assert.match(queries, /parkingNo: vehicle\.parkingNo\?\.trim\(\) \|\| null,/, "local driver context");
    assert.match(queries, /parkingNo: typeof row\.parking_no === "string"/, "Supabase driver context");
  });

  test("only the plate-verified session page shows it", () => {
    assert.match(source("pay", "FineSummary.tsx"), /\{details\.parkingNo && <div><dt>Parking No\.<\/dt><dd>\{details\.parkingNo\}<\/dd><\/div>\}/);
    assert.match(source("pay", "session", "page.tsx"), /deploymentDate: context\.deploymentDate, parkingNo: context\.parkingNo,/);
    // The QR page and the Clamp ID page run before plate verification and show no fine details.
    for (const parts of [["pay", "[token]", "page.tsx"], ["pay", "page.tsx"]]) {
      assert.doesNotMatch(source(...parts), /FineSummary|parkingNo|parking_no/, parts.join("/"));
    }
  });

  test("Migration 024: driver_session_context returns parking_no under the same verification rule", () => {
    const sql = migration024();
    const fn = sql.slice(sql.indexOf("create function public.driver_session_context"), sql.indexOf("$function$;", sql.indexOf("create function public.driver_session_context")));
    assert.match(fn, /officer_name text, parking_no text\)/);
    assert.match(fn, /pr\.full_name, vr\.parking_no/);
    assert.match(fn, /p\.driver_verified_at >= pg_catalog\.now\(\) - interval '20 minutes'/);
    assert.match(fn, /= vr\.vehicle_registration_normalized/);
    assert.match(sql, /grant execute on function public\.driver_session_context\(text, text\) to anon, authenticated;/);
  });
});

describe("E2E Medium 2: driver Seek for Help", () => {
  function lockedClamp(plate = "TST 8001") {
    const fixture = setup();
    deploy(fixture.db, fixture.clampId, plate, 0);
    logic.recordLock(fixture.db, fixture.clampId, OFFICER, "officer", at(1));
    return fixture;
  }
  const ask = (db, input, minutes, keys = [COOKIE_KEY, IP_KEY]) =>
    logic.requestDriverAssistance(db, { clampToken: null, sessionToken: null, clientKeys: keys, ...input }, at(minutes));

  test("from the clamp QR: records one request and builds the officer ASSIST notification", () => {
    const { db, clamp } = lockedClamp();
    const result = ask(db, { clampToken: qrToken(clamp()) }, 2);
    assert.equal(result.status, "ACCEPTED");
    assert.equal(db.assistanceRequests.length, 1);
    assert.equal(db.assistanceRequests[0].clampId, clamp().id);
    assert.equal(db.assistanceRequests[0].vehicleRecordId, db.vehicleRecords[0].id);
    assert.equal(db.assistanceRequests[0].status, "OPEN");
    assert.equal(result.notify.kind, "ASSIST");
    assert.equal(result.notify.clampCode, "CE-UAT-001");
    assert.equal(result.notify.deployment.plate, "TST 8001");
    assert.equal(db.activityLogs.at(-1).action, "ASSIST_REQUESTED");
    assert.equal(clamp().status, "LOCKED", "never changes the clamp");
  });

  test("a repeat is DEDUPED while the request is open, and allowed again later", () => {
    const { db, clamp } = lockedClamp();
    const token = qrToken(clamp());
    assert.equal(ask(db, { clampToken: token }, 2).status, "ACCEPTED");
    const again = ask(db, { clampToken: token }, 3);
    assert.equal(again.status, "DEDUPED");
    assert.equal(again.notify, null, "no second notification");
    assert.equal(db.assistanceRequests.length, 1);
    // Another browser at the same clamp is deduplicated too.
    assert.equal(ask(db, { clampToken: token }, 4, [`c:${"c".repeat(64)}`]).status, "DEDUPED");
    // After an officer acknowledges it, a new request is possible (after the 60 s debounce).
    logic.acknowledgeAssistance(db, db.assistanceRequests[0].id, OFFICER, at(5));
    assert.equal(ask(db, { clampToken: token }, 6, [`c:${"d".repeat(64)}`]).status, "ACCEPTED");
    assert.equal(db.assistanceRequests.length, 2);
    // An open request older than 10 minutes no longer blocks a new one.
    assert.equal(ask(db, { clampToken: token }, 17, [`c:${"e".repeat(64)}`]).status, "ACCEPTED");
  });

  test("per-client limit: 3 per browser in 15 minutes, every call counted", () => {
    const { db, clamp } = lockedClamp();
    const token = qrToken(clamp());
    const statuses = [2, 3, 4, 5].map((minute) => ask(db, { clampToken: token }, minute).status);
    assert.deepEqual(statuses, ["ACCEPTED", "DEDUPED", "DEDUPED", "RATE_LIMITED"]);
    assert.equal(ask(db, { clampToken: token }, 18).status, "ACCEPTED", "window reset after 15 minutes (and the open request is over 10 minutes old)");
  });

  test("invalid or unusable requests create nothing", () => {
    const { db, clamp } = lockedClamp();
    const token = qrToken(clamp());
    assert.equal(ask(db, { clampToken: "short" }, 2).status, "INVALID");
    assert.equal(ask(db, { clampToken: token, sessionToken: crypto.newToken() }, 2).status, "INVALID", "exactly one credential");
    assert.equal(ask(db, {}, 2).status, "INVALID", "no credential");
    assert.equal(ask(db, { clampToken: token }, 2, [IP_KEY]).status, "INVALID", "a browser key is required");
    assert.equal(ask(db, { clampToken: token }, 2, ["c:not-a-hash"]).status, "INVALID");
    assert.equal(ask(db, { clampToken: crypto.newToken() }, 2, [`c:${"f".repeat(64)}`]).status, "UNAVAILABLE", "unknown QR token");
    assert.equal(db.assistanceRequests?.length ?? 0, 0);
  });

  test("a clamp with no live deployment cannot be paged", () => {
    const { db, clamp } = setup();
    assert.equal(ask(db, { clampToken: qrToken(clamp()) }, 2).status, "UNAVAILABLE");
    assert.equal(db.assistanceRequests?.length ?? 0, 0);
  });

  test("a LOCKED clamp whose fine expired can still be paged; a returned clamp cannot", () => {
    const { db, clampId, clamp } = lockedClamp("TST 8201");
    const payment = db.payments[0];
    payment.expiresAt = at(1).toISOString();
    logic.expirePaymentIfNeeded(db, payment, at(30));
    assert.equal(payment.paymentStatus, "EXPIRED");
    const result = ask(db, { clampToken: qrToken(clamp()) }, 31);
    assert.equal(result.status, "ACCEPTED");
    assert.equal(result.notify.deployment.plate, "TST 8201");
    const sql = migration024();
    assert.match(sql, /if v_deployment is null and v_clamp\.status = 'LOCKED' then/);
    // Released and returned to service: nothing to help with.
    const other = lockedClamp("TST 8202");
    pay(other.db, other.clampId, 5); logic.confirmRemoval(other.db, other.clampId, OFFICER, at(10)); logic.markAvailable(other.db, other.clampId, OFFICER, at(11));
    assert.equal(ask(other.db, { clampToken: qrToken(other.clamp()) }, 12).status, "UNAVAILABLE");
    assert.equal(clampId, clamp().id);
  });

  test("from a verified session: only the clamp's current deployment", () => {
    const { db, clampId } = lockedClamp("TST 8101");
    const session = crypto.newToken();
    db.payments[0].sessionTokenHash = crypto.hashToken(session);
    assert.equal(ask(db, { sessionToken: session }, 2).status, "ACCEPTED");
    assert.equal(ask(db, { sessionToken: crypto.newToken() }, 3, [`c:${"9".repeat(64)}`]).status, "UNAVAILABLE", "unknown session");

    // After release and redeployment, the old driver's session reaches nothing.
    pay(db, clampId, 20); logic.confirmRemoval(db, clampId, OFFICER, at(25)); logic.markAvailable(db, clampId, OFFICER, at(26));
    deploy(db, clampId, "TST 8102", 27); logic.recordLock(db, clampId, OFFICER, "officer", at(28));
    const oldSession = crypto.newToken();
    db.payments[0].sessionTokenHash = crypto.hashToken(oldSession);
    assert.equal(ask(db, { sessionToken: oldSession }, 40, [`c:${"8".repeat(64)}`]).status, "UNAVAILABLE");
  });

  test("the action takes only the QR token or the verified session; the page posts no fields", () => {
    const actions = libSource("actions", "driver.ts");
    const action = actions.slice(actions.indexOf("export async function requestHelpAction"), actions.indexOf("export async function startCheckoutAction"));
    assert.match(action, /requestHelpAction\(clampToken: string \| null\)/);
    assert.doesNotMatch(action, /clampCode|formData/, "no typed Clamp ID, no form input");
    assert.match(action, /tooManyAttempts\(`assist:\$\{keys\.cookieKey\}`, 3,/);
    assert.match(action, /openVerifiedDriver\(\)/);
    assert.match(action, /sendDeviceTelegram\(result\.notify\)/, "reuses the device ASSIST Telegram message");
    assert.doesNotMatch(action, /return \{[^}]*result\.notify/, "the notification is never returned to the driver");
    const form = source("pay", "SeekHelpForm.tsx");
    assert.doesNotMatch(form, /<input/, "the form has no fields");
    assert.match(form, /requestHelpAction\.bind\(null, clampToken\)/);
    assert.match(source("pay", "[token]", "page.tsx"), /<SeekHelpForm clampToken=\{token\} \/>/);
    assert.equal(source("pay", "session", "page.tsx").match(/<SeekHelpForm clampToken=\{null\} \/>/g)?.length, 3, "expired, paid and unpaid views");
    assert.doesNotMatch(source("pay", "page.tsx"), /SeekHelpForm/, "not from a typed Clamp ID");
  });

  test("Migration 024: request_driver_assistance mirrors the local rules", () => {
    const sql = migration024();
    assert.match(sql, /create table clampease_private\.driver_assistance_limits/);
    assert.match(sql, /revoke all on table clampease_private\.driver_assistance_limits from public, anon, authenticated, service_role;/);
    // Parenthesised since 8ccf030: PL/pgSQL ends an IF condition at the first THEN outside parentheses.
    assert.match(sql, /if v_requests > \(case when v_key like 'c:%' then 3 else 10 end\) then/);
    assert.match(sql, /\(a\.status = 'OPEN' and a\.requested_at > pg_catalog\.now\(\) - interval '10 minutes'\)/);
    assert.match(sql, /or a\.requested_at > pg_catalog\.now\(\) - interval '60 seconds'/);
    assert.match(sql, /v_deployment := clampease_private\.current_deployment_summary\(v_clamp_id\);/);
    assert.match(sql, /security definer\s+set search_path = ''/);
    assert.match(sql, /grant execute on function public\.request_driver_assistance\(text, text, text, text\[\]\) to anon, authenticated;/);
    assert.match(sql, /notify pgrst, 'reload schema';\s+commit;\s*$/);
    assert.equal(logic.DRIVER_ASSIST_LIMITS.cookie, 3);
    assert.equal(logic.DRIVER_ASSIST_LIMITS.ip, 10);
  });
});

describe("E2E minor fixes", () => {
  const labels = require(path.join(build, "labels.cjs"));
  const vehicle = require(path.join(build, "vehicle-info.cjs"));

  test("activity codes have readable labels", () => {
    assert.equal(labels.actionLabel("VERIFICATION_LOCKED"), "Driver verification locked");
    assert.equal(labels.actionLabel("CLAMP_QR_ISSUED"), "Driver QR issued");
    assert.equal(labels.actionLabel("SOME_NEW_CODE"), "Some new code", "unknown codes are still readable");
    for (const parts of [["admin", "clamps", "[id]", "page.tsx"], ["admin", "[section]", "SectionView.tsx"]]) {
      assert.doesNotMatch(source(...parts), /\.action\.replaceAll\("_", " "\)/, parts.join("/"));
    }
  });

  test("vehicle colours have one spelling", () => {
    assert.equal(vehicle.colourName("white"), "White");
    assert.equal(vehicle.colourName("  DARK   blue "), "Dark Blue");
    assert.equal(vehicle.vehicleSummary("Perodua", "Myvi", "WHITE"), "Perodua Myvi, White");
    assert.equal(vehicle.cleanVehicleInfo({ vehicleBrand: "Perodua", vehicleModel: "Myvi", vehicleColour: "wHITE" }).vehicleColour, "White");
    assert.ok(vehicle.isAutomaticSummary("Perodua Myvi, white", "Perodua", "Myvi", "White"), "older lower-case summaries still count as automatic");
  });

  test("demo seed accounts use the documented addresses", () => {
    const seed = libSource("db", "seed.ts");
    assert.match(seed, /"daniel\.wong@clampease\.test", "OFFICER"/);
    assert.match(seed, /"nurul\.izzati@clampease\.test", "OFFICER"/);
    assert.match(seed, /"admin123@gmail\.com", "ADMIN"/);
  });

  test("favicon, officer navigation label and unbroken clamp codes", () => {
    // Official logo: PNG favicon/app icons from the emblem, no leftover SVG icon.
    const png = (...parts) => readFileSync(path.join(root, "src", "app", ...parts)).subarray(0, 8).toString("hex");
    for (const icon of ["icon.png", "apple-icon.png", "opengraph-image.png"]) assert.equal(png(icon), "89504e470d0a1a0a", icon + " is a PNG");
    assert.equal(existsSync(path.join(root, "src", "app", "icon.svg")), false, "old icon.svg removed");
    assert.equal(readFileSync(path.join(root, "src", "app", "favicon.ico")).readUInt32LE(0), 0x00010000, "favicon.ico is an ICO file");
    const nav = source("admin", "AdminNavigation.tsx");
    assert.match(nav, /\{ key: "clamps", label: "Overview", href: "\/admin\/clamps" \}/);
    assert.equal(nav.match(/label: "Inventory"/g)?.length, 1, "Inventory names only the ADMIN inventory page");
    assert.match(source("globals.css"), /\.data-table \.code-cell \{ white-space: nowrap; \}/);
    assert.match(source("admin", "dashboard", "page.tsx"), /<td className="code-cell">\{device\.clampCode\}<\/td>/);
  });
});

describe("Demo bank (simulated FPX): selected bank, approve, decline, cancel", () => {
  const demoBank = require(path.join(build, "demo-bank.cjs"));
  function lockedWithPayer(plate = "TST 3001") {
    const fixture = setup();
    deploy(fixture.db, fixture.clampId, plate, 0);
    logic.recordLock(fixture.db, fixture.clampId, OFFICER, "officer", at(1));
    const payment = logic.paymentForVehicle(fixture.db, logic.latestVehicle(fixture.db, fixture.clampId).id);
    const token = crypto.newToken();
    payment.sessionTokenHash = crypto.hashToken(token);
    logic.savePayer(fixture.db, token, { fullName: "Test Driver", phone: "0123456789", email: "driver@example.test" }, at(2));
    return { ...fixture, payment, token };
  }

  test("only listed banks are accepted; the page shows the chosen bank as text", () => {
    assert.equal(demoBank.DEMO_FPX_BANKS.length, 14);
    demoBank.DEMO_FPX_BANKS.forEach((name, index) => {
      assert.equal(demoBank.demoBankChoice(String(index)), index, name);
      assert.match(demoBank.demoBankInitials(name), /^[A-Z]{2,4}$/, `${name} has a text badge`);
    });
    for (const bad of ["14", "-1", "1.5", "Maybank", "", "999", undefined, null, 3]) assert.equal(demoBank.demoBankChoice(bad), null, String(bad));
    assert.equal(demoBank.demoBankInitials("Hong Leong Bank"), "HL");
    assert.equal(demoBank.demoBankInitials("CIMB Bank"), "CIMB");
    assert.equal(demoBank.demoBankInitials("Maybank"), "MAY");
  });

  test("approve: PAID with a receipt, clamp stays PAID_AWAITING_REMOVAL, a second approval cannot pay again", () => {
    const { db, token, payment, clamp } = lockedWithPayer();
    logic.completeSimulatedPayment(db, token, at(3));
    assert.equal(payment.paymentStatus, "PAID");
    assert.equal(payment.simulated, true);
    assert.ok(payment.receiptTokenHash && payment.receiptNumber, "receipt issued");
    assert.equal(clamp().status, "PAID_AWAITING_REMOVAL", "payment never releases the clamp");
    const receipt = payment.receiptNumber;
    for (const repeat of [() => logic.completeSimulatedPayment(db, token, at(4)), () => logic.failSimulatedPayment(db, token, at(4))]) {
      assert.throws(repeat, (error) => error.code === "ALREADY_PAID");
    }
    assert.equal(payment.receiptNumber, receipt, "no second receipt");
    assert.equal(db.payments.filter((item) => item.paymentStatus === "PAID").length, 1);
    assert.equal(db.activityLogs.filter((log) => log.action === "PAYMENT_PAID").length, 1);
  });

  test("decline: nothing charged, clamp stays LOCKED, payer kept, and the driver can pay afterwards", () => {
    const { db, token, payment, clamp } = lockedWithPayer();
    logic.failSimulatedPayment(db, token, at(3));
    assert.equal(payment.paymentStatus, "FAILED");
    assert.equal(payment.paidAt, null);
    assert.equal(payment.receiptTokenHash ?? null, null, "no receipt for a declined payment");
    assert.equal(clamp().status, "LOCKED");
    assert.deepEqual([payment.payerName, payment.payerPhone, payment.payerEmail], ["Test Driver", "0123456789", "driver@example.test"]);
    logic.completeSimulatedPayment(db, token, at(5));
    assert.equal(payment.paymentStatus, "PAID");
    assert.equal(clamp().status, "PAID_AWAITING_REMOVAL");
  });

  test("invalid or expired sessions cannot pay", () => {
    const { db, payment } = lockedWithPayer();
    assert.throws(() => logic.completeSimulatedPayment(db, crypto.newToken(), at(3)), /invalid or has expired/);
    const { db: db2, token: token2, payment: payment2 } = lockedWithPayer("TST 3002");
    assert.throws(() => logic.completeSimulatedPayment(db2, token2, at(15 * 24 * 60)), /expired/i);
    assert.notEqual(payment2.paymentStatus, "PAID");
    assert.equal(payment.paymentStatus, "PENDING");
  });

  test("page: local demo only, simulation disclosure, bank/reference/amount/payer, no credential fields", () => {
    const page = source("pay", "demo-bank", "page.tsx");
    assert.match(page, /if \(!demoBankAvailable\(\)\) notFound\(\);/);
    assert.match(libSource("payments.ts"), /return simulatedPaymentsAvailable\(\) && process\.env\.VERCEL_ENV !== "production";/);
    assert.match(page, /SIMULATION – NO REAL MONEY/);
    assert.match(page, /demoBankChoice\(\(await searchParams\)\.bank\)/);
    assert.match(page, /if \(bank === null\) redirect\("\/pay\/session"\);/, "unknown bank never opens the page");
    assert.match(page, /context\.paymentStatus === "PAID" \|\| context\.clampStatus !== "LOCKED"/, "paid or unlocked sessions go back to the fine page");
    for (const field of ["bankName", "context.paymentReference", "formatRM(context.fineAmount)", "context.payerName", "context.payerPhone", "context.clampCode"]) {
      assert.ok(page.includes(field), `shows ${field}`);
    }
    assert.match(page, /href=\{`\/pay\/session\?checkout=cancelled&bank=\$\{bank\}`\}/, "Cancel is a plain link: no payment is created");
    const form = source("pay", "demo-bank", "DemoBankForm.tsx");
    assert.match(form, /<input type="hidden" name="bank" value=\{bank\} \/>/);
    assert.equal(form.match(/disabled=\{pending\}/g)?.length, 2, "both buttons lock while the request runs");
    for (const code of [page, form]) assert.doesNotMatch(code, /type="password"|name="(otp|pin|card|cvv|username|password)"/i);
  });

  test("actions: server-side settlement, decline returns 'declined', repeat after success shows the confirmation", () => {
    const actions = libSource("actions", "driver.ts");
    assert.match(actions, /const bank = demoBankChoice\(formData\.get\("bank"\)\);\r?\n\s+if \(bank === null\) return \{ error: "Choose your bank\." \};/);
    assert.match(actions, /redirect\(`\/pay\/demo-bank\?bank=\$\{bank\}`\);/);
    assert.match(actions, /if \(decision === "approve"\) completeSimulatedPayment\(db, sessionToken\);\r?\n\s+else failSimulatedPayment\(db, sessionToken\);/);
    assert.match(actions, /\?checkout=declined/);
    assert.match(actions, /error\.code === "ALREADY_PAID"\) redirect\(DRIVER_SESSION_PATH\)/);
    const session = source("pay", "session", "page.tsx");
    assert.match(session, /const declined = checkout === "declined" && state === "FAILED";/);
    assert.match(session, /title="Payment not charged"/);
    assert.match(session, /initialBank=\{demoBankChoice\(bank\) \?\? 0\}/, "bank choice preserved after decline/cancel");
    assert.match(source("pay", "FpxBankList.tsx"), /useState\(initialBank\)/);
  });
});
