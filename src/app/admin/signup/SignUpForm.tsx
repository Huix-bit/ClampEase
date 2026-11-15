"use client";

import { useActionState } from "react";
import { signUpAction } from "@/lib/actions/auth";
import { MAX_PASSWORD_BYTES, MIN_PASSWORD_LENGTH } from "@/lib/password-policy";

export default function SignUpForm() {
  const [state, formAction, pending] = useActionState(signUpAction, {});

  return (
    <form action={formAction} className="login-form">
      <label htmlFor="email">Work email</label>
      <input id="email" name="email" type="email" autoComplete="username" maxLength={254} required />
      <label htmlFor="password">Password</label>
      <input
        id="password"
        name="password"
        type="password"
        autoComplete="new-password"
        minLength={MIN_PASSWORD_LENGTH}
        maxLength={MAX_PASSWORD_BYTES}
        required
      />
      <label htmlFor="confirmPassword">Confirm password</label>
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
      <button className="action-link" type="submit" disabled={pending}>{pending ? "Creating account..." : "Create account"}</button>
    </form>
  );
}
