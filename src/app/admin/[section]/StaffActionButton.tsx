"use client";

import { useActionState } from "react";
import type { ActionState } from "@/lib/types";

/** One staff action (approve / change role / revoke). The server action re-checks ADMIN. */
export default function StaffActionButton({
  action,
  label,
  variant = "primary",
}: {
  action: (previous: ActionState, formData: FormData) => Promise<ActionState>;
  label: string;
  variant?: "primary" | "secondary";
}) {
  const [state, formAction, pending] = useActionState(action, {});

  return (
    <form action={formAction} className="staff-action">
      <button className={variant === "primary" ? "small-action" : "secondary-button"} type="submit" disabled={pending}>
        {pending ? "Saving..." : label}
      </button>
      {state.error && <p className="form-error" role="alert">{state.error}</p>}
    </form>
  );
}
