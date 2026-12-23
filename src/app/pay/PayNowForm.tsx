"use client";

import { useActionState } from "react";
import { Loader2, Lock } from "lucide-react";
import { startCheckoutAction } from "@/lib/actions/driver";

/** Starts (or resumes) Stripe Checkout. Posts nothing: the server reads the amount from the database. */
export default function PayNowForm({ label = "Pay now", attempt }: { label?: string; attempt: string }) {
  const [state, formAction, pending] = useActionState(startCheckoutAction, {});

  return (
    <form action={formAction} className="driver-form pay-now-form">
      <input type="hidden" name="attempt" value={attempt} />
      {state.error && <p id="pay-now-error" className="form-error" role="alert">{state.error}</p>}
      <button className="action-link pay-primary" type="submit" disabled={pending} aria-describedby="pay-now-note">
        {pending ? <><Loader2 size={18} className="spin" aria-hidden="true" /> Opening secure checkout…</> : <><Lock size={17} aria-hidden="true" /> {label}</>}
      </button>
      <p id="pay-now-note" className="pay-now-note">
        Processed securely by Stripe. You will return here after paying.
      </p>
    </form>
  );
}
