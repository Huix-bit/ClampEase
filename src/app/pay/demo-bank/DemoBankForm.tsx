"use client";

import { useActionState } from "react";
import { demoBankAction } from "@/lib/actions/driver";

export default function DemoBankForm() {
  const [state, formAction, pending] = useActionState(demoBankAction, {});
  return (
    <form action={formAction} className="demo-bank-actions">
      {state.error && <p className="demo-bank-error" role="alert">{state.error}</p>}
      <button type="submit" name="decision" value="approve" className="demo-bank-approve" disabled={pending}>{pending ? "Processing..." : "Approve"}</button>
      <button type="submit" name="decision" value="decline" className="demo-bank-decline" disabled={pending}>Decline</button>
    </form>
  );
}
