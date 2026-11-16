"use client";

import { useActionState } from "react";
import { RotateCcw } from "lucide-react";
import { redeployClampAction } from "@/lib/actions/operations";

export default function RedeployForm({ clampId }: { clampId: string }) {
  const action = redeployClampAction.bind(null, clampId);
  const [state, formAction, pending] = useActionState(action, {});

  return (
    <form action={formAction} className="physical-lock-form">
      <label>
        <input type="checkbox" name="readyForRedeployment" value="yes" required />
        <span>I confirm this released clamp has been inspected and is ready for its next deployment.</span>
      </label>
      {state.error && <p className="form-error" role="alert">{state.error}</p>}
      <button className="action-link" type="submit" disabled={pending}>
        <RotateCcw size={16} aria-hidden="true" />
        {pending ? "Returning to service..." : "Return clamp to service"}
      </button>
      <p className="lock-note">The clamp becomes Available. Past deployments, payments and receipts are kept, and any unpaid driver QR links for it stop working.</p>
    </form>
  );
}
