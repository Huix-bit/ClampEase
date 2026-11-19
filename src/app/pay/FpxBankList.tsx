"use client";

import { useActionState } from "react";
import { startDemoBankAction } from "@/lib/actions/driver";

/** Demo mode: payer details + FPX bank picker (names only). Every choice opens the fictional demo bank. */
export default function FpxBankList({ banks, payer }: { banks: readonly string[]; payer: { name: string; phone: string; email: string } }) {
  const [state, formAction, pending] = useActionState(startDemoBankAction, {});
  return (
    <form action={formAction} className="driver-form payment-form">
      <label htmlFor="fullName">Payer name</label>
      <input id="fullName" name="fullName" autoComplete="name" defaultValue={payer.name} maxLength={80} required />
      <label htmlFor="phone">Phone number</label>
      <input id="phone" name="phone" type="tel" autoComplete="tel" defaultValue={payer.phone} maxLength={20} required />
      <label htmlFor="email">Email <span>(optional)</span></label>
      <input id="email" name="email" type="email" autoComplete="email" defaultValue={payer.email} maxLength={120} />
      <fieldset className="fpx-banks">
        <legend>Choose your bank</legend>
        {banks.map((name, index) => (
          <label key={name} className="fpx-bank">
            <input type="radio" name="bank" value={index} required defaultChecked={index === 0} /> {name}
          </label>
        ))}
      </fieldset>
      {state.error && <p className="form-error" role="alert">{state.error}</p>}
      <button className="action-link" type="submit" disabled={pending}>{pending ? "Opening bank..." : "Continue to bank"}</button>
    </form>
  );
}
