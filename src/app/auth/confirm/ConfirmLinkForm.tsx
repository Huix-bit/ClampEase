"use client";

import { useActionState, useRef } from "react";
import Link from "next/link";
import { confirmEmailLinkAction } from "@/lib/actions/auth";
import { ADMIN_LOGIN_PATH, type EmailLinkType } from "@/lib/supabase/staff-access";

export default function ConfirmLinkForm({ tokenHash, type }: { tokenHash: string; type: EmailLinkType }) {
  const [state, formAction, pending] = useActionState(confirmEmailLinkAction, {});
  // Blocks a second submit fired before React re-renders with `pending`.
  const submitted = useRef(false);

  if (state.error) {
    return (
      <>
        <p className="form-error" role="alert">{state.error}</p>
        <Link className="back-link" href={ADMIN_LOGIN_PATH}>Go to sign in</Link>
      </>
    );
  }

  return (
    <form
      action={formAction}
      className="login-form"
      onSubmit={(event) => {
        if (submitted.current) event.preventDefault();
        submitted.current = true;
      }}
    >
      <input type="hidden" name="token_hash" value={tokenHash} />
      <input type="hidden" name="type" value={type} />
      <button className="action-link" type="submit" disabled={pending}>
        {pending ? "Confirming..." : type === "invite" ? "Accept invitation" : "Continue to reset password"}
      </button>
    </form>
  );
}
