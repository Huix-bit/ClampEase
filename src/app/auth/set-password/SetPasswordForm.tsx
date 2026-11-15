"use client";

import { useActionState } from "react";
import { setPasswordAction } from "@/lib/actions/auth";
import { MAX_PASSWORD_BYTES, MIN_PASSWORD_LENGTH } from "@/lib/password-policy";

export default function SetPasswordForm() {
  const [state, formAction, pending] = useActionState(setPasswordAction, {});

  return (
    <form action={formAction} className="login-form">
      <label htmlFor="password">New password</label>
      <input
        id="password"
        name="password"
        type="password"
        autoComplete="new-password"
        minLength={MIN_PASSWORD_LENGTH}
        maxLength={MAX_PASSWORD_BYTES}
        required
      />
      <label htmlFor="confirmPassword">Confirm new password</label>
      <input
        id="confirmPassword"
        name="confirmPassword"
        type="password"
        autoComplete="new-password"
        minLength={MIN_PASSWORD_LENGTH}
        maxLength={MAX_PASSWORD_BYTES}
        required
      />
      {state.error && <p className="form-error" role="alert">{state.error}</p>}
      <button className="action-link" type="submit" disabled={pending}>{pending ? "Saving..." : "Save password"}</button>
    </form>
  );
}
