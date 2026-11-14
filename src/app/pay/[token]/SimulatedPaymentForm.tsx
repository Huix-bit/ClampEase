"use client";

import { useActionState } from "react";
import { simulatedPaymentAction } from "@/lib/actions/driver";

export default function SimulatedPaymentForm({ token, payer }: { token: string; payer: { name: string; phone: string; email: string } }) {
  const action = simulatedPaymentAction.bind(null, token);
  const [state, formAction, pending] = useActionState(action, {});

  return (
    <form action={formAction} className="driver-form payment-form">
      <label htmlFor="fullName">Payer name</label>
      <input id="fullName" name="fullName" autoComplete="name" defaultValue={payer.name} maxLength={80} required />
      <label htmlFor="phone">Phone number</label>
      <input id="phone" name="phone" type="tel" autoComplete="tel" defaultValue={payer.phone} maxLength={20} required />
      <label htmlFor="email">Email <span>(optional)</span></label>
      <input id="email" name="email" type="email" autoComplete="email" defaultValue={payer.email} maxLength={120} />
      {state.error && <p className="form-error" role="alert">{state.error}</p>}
      <p className="simulation-note">Simulation only. No real payment is processed.</p>
      <div className="payment-actions">
        <button className="action-link" type="submit" name="outcome" value="paid" disabled={pending}>
          {pending ? "Processing..." : "Simulate successful payment"}
        </button>
        <button className="secondary-button" type="submit" name="outcome" value="failed" disabled={pending}>
          Simulate failed payment
        </button>
      </div>
    </form>
  );
}