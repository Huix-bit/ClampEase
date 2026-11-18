"use client";

import { useActionState } from "react";
import { CreditCard } from "lucide-react";
import { startCheckoutAction } from "@/lib/actions/driver";

/** Starts (or resumes) Stripe Checkout. Posts nothing: the server reads the amount from the database. */
export default function PayNowForm({ label = "Pay now", attempt }: { label?: string; attempt: string }) {
  const [state, formAction, pending] = useActionState(startCheckoutAction, {});

  return (
    <form action={formAction} className="driver-form pay-now-form">
      <input type="hidden" name="attempt" value={attempt} />
      {state.error && <p className="form-error" role="alert">{state.error}</p>}
      <button className="action-link" type="submit" disabled={pending}>
        <CreditCard size={17} aria-hidden="true" /> {pending ? "Opening secure payment..." : label}
      </button>
      <p className="simulation-note">Card or FPX online banking, processed securely by Stripe. Paying never unlocks the clamp; an officer removes it.</p>
    </form>
  );
}
