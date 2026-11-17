"use client";

import { useActionState } from "react";
import { ArrowRight } from "lucide-react";
import { openDriverSessionAction } from "@/lib/actions/driver";

/** Plate check for a scanned clamp QR, or Clamp ID + plate when `clampToken` is null. */
export default function DriverLookupForm({ clampToken }: { clampToken: string | null }) {
  const [state, formAction, pending] = useActionState(openDriverSessionAction.bind(null, clampToken), {});

  return (
    <form action={formAction} className="driver-form">
      {clampToken === null && <>
        <label htmlFor="clampCode">Clamp ID</label>
        <input id="clampCode" name="clampCode" autoComplete="off" autoCapitalize="characters" maxLength={40} placeholder="Printed under the QR code" required />
      </>}
      <label htmlFor="registration">Vehicle registration number</label>
      <input id="registration" name="registration" autoComplete="off" autoCapitalize="characters" maxLength={20} required />
      {state.error && <p className="form-error" role="alert">{state.error}</p>}
      <button className="action-link" type="submit" disabled={pending}>
        {pending ? "Checking..." : "Find my fine"} <ArrowRight size={17} aria-hidden="true" />
      </button>
    </form>
  );
}
