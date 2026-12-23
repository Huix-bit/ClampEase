"use client";

import { useActionState, useState } from "react";
import { Landmark, Loader2 } from "lucide-react";
import { startDemoBankAction } from "@/lib/actions/driver";
import { submitWithoutReset } from "@/lib/form-submit";

/** Demo mode: payer details + FPX bank picker (names only). Every choice opens the fictional demo bank. */
export default function FpxBankList({ banks, payer, initialBank = 0 }: { banks: readonly string[]; payer: { name: string; phone: string; email: string }; initialBank?: number }) {
  const [state, formAction, pending] = useActionState(startDemoBankAction, {});
  // Controlled fields: React 19 resets uncontrolled fields after a form action, which
  // cleared the payer's typed details whenever the server rejected them.
  const [details, setDetails] = useState({ fullName: payer.name, phone: payer.phone, email: payer.email });
  const [bank, setBank] = useState(initialBank);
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
      <fieldset className="fpx-banks">
        <legend>Choose your bank</legend>
        {banks.map((name, index) => (
          <label key={name} className="fpx-bank">
            <input type="radio" name="bank" value={index} required checked={bank === index} onChange={() => setBank(index)} />
            <Landmark size={15} aria-hidden="true" /> {name}
          </label>
        ))}
      </fieldset>
      {state.error && <p className="form-error" role="alert">{state.error}</p>}
      <button className="action-link pay-primary" type="submit" disabled={pending}>
        {pending ? <><Loader2 size={17} className="spin" aria-hidden="true" /> Opening bank…</> : "Continue to bank"}
      </button>
    </form>
  );
}
