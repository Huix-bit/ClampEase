"use client";

import { useActionState } from "react";
import { updateSystemSettingsAction } from "@/lib/actions/operations";

/** ADMIN-only editor for the system settings; the server action re-checks the role. */
export default function SettingsForm({ telegramNotificationsEnabled }: { telegramNotificationsEnabled: boolean }) {
  const [state, formAction, pending] = useActionState(updateSystemSettingsAction, {});

  return (
    <form action={formAction} className="physical-lock-form">
      <label>
        <input type="checkbox" name="telegramNotificationsEnabled" defaultChecked={telegramNotificationsEnabled} />
        <span>Send Telegram notifications for tamper alerts</span>
      </label>
      {state.error && <p className="form-error" role="alert">{state.error}</p>}
      {state.notice && <p className="lock-note" role="status">{state.notice}</p>}
      <button className="action-link" type="submit" disabled={pending}>
        {pending ? "Saving..." : "Save settings"}
      </button>
    </form>
  );
}
