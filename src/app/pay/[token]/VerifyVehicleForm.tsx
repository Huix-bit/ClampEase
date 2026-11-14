"use client";

import { useActionState } from "react";
import { ArrowRight } from "lucide-react";
import { verifyVehicleAction } from "@/lib/actions/driver";

export default function VerifyVehicleForm({ token }: { token: string }) {
  const action = verifyVehicleAction.bind(null, token);
  const [state, formAction, pending] = useActionState(action, {});

  return (
    <form action={formAction} className="driver-form">
      <label htmlFor="registration">Vehicle registration number</label>
      <input id="registration" name="registration" autoComplete="off" autoCapitalize="characters" maxLength={20} required />
      {state.error && <p className="form-error" role="alert">{state.error}</p>}
      <button className="action-link" type="submit" disabled={pending}>
        {pending ? "Checking..." : "Verify vehicle"} <ArrowRight size={17} aria-hidden="true" />
      </button>
    </form>
  );
}