"use client";

import { useActionState } from "react";
import { LifeBuoy, Loader2 } from "lucide-react";
import { requestHelpAction } from "@/lib/actions/driver";

/**
 * Driver "Seek for Help". `clampToken` is the scanned clamp QR token; null means the
 * plate-verified session in this browser's cookie. The form posts nothing else: the
 * server decides which clamp the request is for.
 */
export default function SeekHelpForm({ clampToken }: { clampToken: string | null }) {
  const [state, formAction, pending] = useActionState(requestHelpAction.bind(null, clampToken), {});
  const sent = Boolean(state.notice);

  return (
    <section className="seek-help" aria-labelledby="seek-help-heading">
      <h2 id="seek-help-heading">Need help?</h2>
      <p id="seek-help-note">Ask an officer to come to this clamp, for example if your registration does not match or you cannot pay online.</p>
      <form action={formAction} className="seek-help-form">
        <button className="secondary-button seek-help-button" type="submit" disabled={pending || sent} aria-describedby="seek-help-note">
          {pending ? <><Loader2 size={17} className="spin" aria-hidden="true" /> Sending…</> : <><LifeBuoy size={17} aria-hidden="true" /> {sent ? "Help requested" : "Seek for Help"}</>}
        </button>
      </form>
      {state.notice && <p className="seek-help-notice" role="status">{state.notice}</p>}
      {state.error && <p className="form-error" role="alert">{state.error}</p>}
    </section>
  );
}
