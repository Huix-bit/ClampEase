"use client";

import { useActionState } from "react";
import { RefreshCw } from "lucide-react";
import { rotateClampQrAction } from "@/lib/actions/catalog";

export default function RotateQrForm({ clampId, hasQr }: { clampId: string; hasQr: boolean }) {
  const [state, formAction, pending] = useActionState(rotateClampQrAction.bind(null, clampId), {});

  return (
    <form action={formAction} className="physical-lock-form" aria-label={hasQr ? "Rotate QR" : "Issue QR"}>
      {hasQr && <label><input type="checkbox" name="confirmRotate" value="yes" required /> <span>The current QR label will stop working immediately. I will print and attach the new one.</span></label>}
      {!hasQr && <input type="hidden" name="confirmRotate" value="yes" />}
      {state.error && <p className="form-error" role="alert">{state.error}</p>}
      {state.notice && <p className="lock-note" role="status">{state.notice}</p>}
      <button className="action-link" type="submit" disabled={pending}><RefreshCw size={15} aria-hidden="true" /> {pending ? "Saving..." : hasQr ? "Rotate QR" : "Issue QR"}</button>
    </form>
  );
}
