"use client";

import { useActionState, useState } from "react";
import { Loader2 } from "lucide-react";
import { simulatedPaymentAction } from "@/lib/actions/driver";
import { submitWithoutReset } from "@/lib/form-submit";

/** Local demo only. Pays the fine of the plate-matched session held in this browser's cookie. */
export default function SimulatedPaymentForm({ payer }: { payer: { name: string; phone: string; email: string } }) {
  const [state, formAction, pending] = useActionState(simulatedPaymentAction, {});
  // Controlled fields: React 19 resets uncontrolled fields after a form action, which
  // cleared the payer's typed details whenever the server rejected them.
  const [details, setDetails] = useState({ fullName: payer.name, phone: payer.phone, email: payer.email });
  const setField = (key: keyof typeof details) => (event: React.ChangeEvent<HTMLInputElement>) =>
    setDetails((current) => ({ ...current, [key]: event.target.value }));

  return (
    <form action={formAction} onSubmit={submitWithoutReset(formAction)} className="driver-form payment-form">
      <div className="field">
        <label htmlFor="fullName">Payer name</label>
        <input id="fullName" name="fullName" autoComplete="name" value={details.fullName} onChange={setField("fullName")} maxLength={80} required />
      </div>
      <div className="field">
        <label htmlFor="phone">Phone number</label>
        <input id="phone" name="phone" type="tel" autoComplete="tel" value={details.phone} onChange={setField("phone")} maxLength={20} required />
      </div>
      <div className="field">
        <label htmlFor="email">Email <span>(optional)</span></label>
        <input id="email" name="email" type="email" autoComplete="email" value={details.email} onChange={setField("email")} maxLength={120} />
      </div>
      {state.error && <p className="form-error" role="alert">{state.error}</p>}
      <p className="simulation-note">Simulation only. No real payment is processed.</p>
      <div className="payment-actions">
        <button className="action-link" type="submit" name="outcome" value="paid" disabled={pending}>
          {pending ? <><Loader2 size={17} className="spin" aria-hidden="true" /> Processing…</> : "Simulate successful payment"}
        </button>
        <button className="secondary-button" type="submit" name="outcome" value="failed" disabled={pending}>
          Simulate failed payment
        </button>
      </div>
    </form>
  );
}
