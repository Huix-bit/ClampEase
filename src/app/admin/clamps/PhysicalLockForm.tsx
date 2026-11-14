"use client";

import { useActionState } from "react";
import { LockKeyhole } from "lucide-react";
import { confirmPhysicalLockAction } from "@/lib/actions/operations";

export default function PhysicalLockForm({ clampId }: { clampId: string }) {
  const action = confirmPhysicalLockAction.bind(null, clampId);
  const [state, formAction, pending] = useActionState(action, {});

  return (
    <form action={formAction} className="physical-lock-form">
      <label>
        <input type="checkbox" name="physicalLockConfirmed" value="yes" required />
        <span>I confirm this wheel clamp is physically attached to the vehicle and locked.</span>
      </label>
      {state.error && <p className="form-error" role="alert">{state.error}</p>}
      <button className="action-link" type="submit" disabled={pending}>
        <LockKeyhole size={16} aria-hidden="true" />
        {pending ? "Recording..." : "Confirm physical LOCK"}
      </button>
      <p className="lock-note">This records an officer confirmation only. It does not send a command to the clamp or ESP32.</p>
    </form>
  );
}