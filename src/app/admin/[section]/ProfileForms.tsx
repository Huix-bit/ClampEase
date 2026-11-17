"use client";

import { useActionState } from "react";
import { changePasswordAction, updateMyProfileAction } from "@/lib/actions/profile";
import { MAX_PASSWORD_BYTES, MIN_PASSWORD_LENGTH } from "@/lib/password-policy";

/** Every staff role edits their own display name; the RPC only ever touches the caller's row. */
export function EditNameForm({ fullName }: { fullName: string }) {
  const [state, formAction, pending] = useActionState(updateMyProfileAction, {});

  return (
    <form action={formAction} className="profile-form" aria-label="Edit name">
      <div className="field-group">
        <label htmlFor="profile-full-name">Display name</label>
        <input id="profile-full-name" name="fullName" defaultValue={fullName} minLength={2} maxLength={80} autoComplete="name" required />
      </div>
      {state.error && <p className="form-error" role="alert">{state.error}</p>}
      {state.notice && <p className="lock-note" role="status">{state.notice}</p>}
      <button className="action-link" type="submit" disabled={pending}>{pending ? "Saving..." : "Save name"}</button>
    </form>
  );
}

/** Requires the current password; the server action re-verifies it before changing anything. */
export function ChangePasswordForm({ email }: { email: string }) {
  const [state, formAction, pending] = useActionState(changePasswordAction, {});

  return (
    <form action={formAction} className="profile-form" aria-label="Change password">
      {/* Lets password managers associate the new password with this account. */}
      <input type="text" name="username" value={email} autoComplete="username" readOnly hidden />
      <div className="field-group">
        <label htmlFor="profile-current-password">Current password</label>
        <input id="profile-current-password" name="currentPassword" type="password" autoComplete="current-password" maxLength={200} required />
      </div>
      <div className="field-group">
        <label htmlFor="profile-new-password">New password</label>
        <input id="profile-new-password" name="newPassword" type="password" autoComplete="new-password" minLength={MIN_PASSWORD_LENGTH} maxLength={MAX_PASSWORD_BYTES} required />
        <small>At least {MIN_PASSWORD_LENGTH} characters.</small>
      </div>
      <div className="field-group">
        <label htmlFor="profile-confirm-password">Confirm new password</label>
        <input id="profile-confirm-password" name="confirmPassword" type="password" autoComplete="new-password" minLength={MIN_PASSWORD_LENGTH} maxLength={MAX_PASSWORD_BYTES} required />
      </div>
      {state.error && <p className="form-error" role="alert">{state.error}</p>}
      {state.notice && <p className="lock-note" role="status">{state.notice}</p>}
      <button className="action-link" type="submit" disabled={pending}>{pending ? "Saving..." : "Change password"}</button>
    </form>
  );
}
