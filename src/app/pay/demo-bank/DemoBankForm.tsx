"use client";

import { useActionState } from "react";
import { demoBankAction } from "@/lib/actions/driver";

/** Approve / Decline for the simulated bank. Both buttons lock while the server settles, so a double click sends one request. */
export default function DemoBankForm({ bank }: { bank: number }) {
  const [state, formAction, pending] = useActionState(demoBankAction, {});
  return (
    <form action={formAction} className="demo-bank-actions">
      <input type="hidden" name="bank" value={bank} />
      {state.error && <p className="demo-bank-error" role="alert">{state.error}</p>}
      <button type="submit" name="decision" value="approve" className="demo-bank-approve" disabled={pending}>{pending ? "Processing..." : "Approve payment"}</button>
      <button type="submit" name="decision" value="decline" className="demo-bank-decline" disabled={pending}>Decline payment</button>
    </form>
  );
}
