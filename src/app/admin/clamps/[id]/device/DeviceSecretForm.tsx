"use client";

import { useActionState } from "react";
import { KeyRound } from "lucide-react";
import { rotateDeviceSecretAction, type DeviceSecretState } from "@/lib/actions/catalog";

/** Shows a new device secret exactly once, in the response to the ADMIN's own request. */
export default function DeviceSecretForm({ clampId, deviceId, hasSecret }: { clampId: string; deviceId: string; hasSecret: boolean }) {
  const [state, formAction, pending] = useActionState<DeviceSecretState, FormData>(rotateDeviceSecretAction.bind(null, clampId), {});

  return (
    <form action={formAction} className="physical-lock-form" aria-label={hasSecret ? "Rotate device secret" : "Issue device secret"}>
      <label>
        <input type="checkbox" name="confirmRotate" value="yes" required />
        <span>{hasSecret ? "The current secret stops working immediately. I will reflash the device with the new one." : "I will copy the secret into the device firmware now; it is shown only once."}</span>
      </label>
      {state.error && <p className="form-error" role="alert">{state.error}</p>}
      {state.secret && <div className="secret-once" role="status">
        <p className="lock-note">{state.notice}</p>
        <code className="secret-value" data-testid="device-secret">{state.secret}</code>
        <pre className="secret-snippet">{`#define DEVICE_ID     "${deviceId}"\n#define DEVICE_SECRET "${state.secret}"`}</pre>
      </div>}
      <button className="action-link" type="submit" disabled={pending}><KeyRound size={15} aria-hidden="true" /> {pending ? "Saving..." : hasSecret ? "Rotate secret" : "Issue secret"}</button>
    </form>
  );
}
