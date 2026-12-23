"use client";

import { useActionState, useState } from "react";
import { ArrowRight, Loader2 } from "lucide-react";
import { openDriverSessionAction } from "@/lib/actions/driver";

/** Plate check for a scanned clamp QR, or Clamp ID + plate when `clampToken` is null. */
export default function DriverLookupForm({ clampToken }: { clampToken: string | null }) {
  const [state, formAction, pending] = useActionState(openDriverSessionAction.bind(null, clampToken), {});
  // Controlled so a "no match" answer does not clear what the driver typed.
  const [clampCode, setClampCode] = useState("");
  const [registration, setRegistration] = useState("");
  const invalid = state.error ? true : undefined;
  const describe = (hint: string) => (state.error ? `${hint} lookup-error` : hint);

  return (
    <form action={formAction} className="driver-form lookup-form">
      {clampToken === null && <div className="field">
        <label htmlFor="clampCode">Clamp ID</label>
        <p id="clampCode-hint" className="field-hint">Printed under the QR code on the clamp, for example CE-CLP-005.</p>
        <input id="clampCode" name="clampCode" value={clampCode} onChange={(event) => setClampCode(event.target.value)}
          autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} maxLength={40} required
          aria-describedby={describe("clampCode-hint")} aria-invalid={invalid} className="code-input" />
      </div>}
      <div className="field">
        <label htmlFor="registration">Vehicle registration number</label>
        <p id="registration-hint" className="field-hint">As shown on your number plate, for example WXY 1234. Spaces and capitals do not matter.</p>
        <input id="registration" name="registration" value={registration} onChange={(event) => setRegistration(event.target.value)}
          autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} enterKeyHint="go" maxLength={20} required
          aria-describedby={describe("registration-hint")} aria-invalid={invalid} className="code-input plate-input" />
      </div>
      {state.error && <p id="lookup-error" className="form-error" role="alert">{state.error}</p>}
      <button className="action-link pay-primary" type="submit" disabled={pending}>
        {pending ? <><Loader2 size={18} className="spin" aria-hidden="true" /> Checking…</> : <>Find my fine <ArrowRight size={17} aria-hidden="true" /></>}
      </button>
    </form>
  );
}
