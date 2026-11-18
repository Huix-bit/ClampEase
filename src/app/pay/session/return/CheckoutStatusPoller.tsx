"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Check, CircleAlert, Loader2 } from "lucide-react";

type State = "PAID" | "FAILED" | "PROCESSING" | "PENDING" | "EXPIRED" | "INVALID" | "UNAVAILABLE";

const POLL_MS = 2500;
const GIVE_UP_MS = 3 * 60 * 1000;

/**
 * After Stripe redirects back, the page asks the server (which reads the
 * database) until the webhook has recorded the result. The redirect itself is
 * never treated as proof of payment.
 */
export default function CheckoutStatusPoller() {
  const [state, setState] = useState<State>("PENDING");
  const [timedOut, setTimedOut] = useState(false);

  useEffect(() => {
    let stopped = false;
    const started = Date.now();
    async function poll() {
      try {
        const response = await fetch("/api/pay/status", { cache: "no-store" });
        const body = (await response.json()) as { state?: State };
        if (!stopped && body.state) setState(body.state);
        if (body.state === "PAID" || body.state === "FAILED" || body.state === "EXPIRED" || body.state === "INVALID") return;
      } catch {
        /* keep polling */
      }
      if (Date.now() - started > GIVE_UP_MS) {
        if (!stopped) setTimedOut(true);
        return;
      }
      if (!stopped) setTimeout(poll, POLL_MS);
    }
    void poll();
    return () => { stopped = true; };
  }, []);

  if (state === "PAID") {
    return <div className="payment-result success-result" data-state="PAID"><Check size={20} /><div><strong>Payment confirmed</strong><p>Your payment has been recorded. An officer will remove the clamp.</p></div><Link className="action-link" href="/pay/session">View receipt</Link></div>;
  }
  if (state === "FAILED") {
    return <div className="payment-result" data-state="FAILED"><CircleAlert size={20} /><div><strong>Payment did not go through</strong><p>You have not been charged for this attempt. You can try again.</p></div><Link className="action-link" href="/pay/session">Try again</Link></div>;
  }
  if (state === "EXPIRED" || state === "INVALID") {
    return <div className="payment-result" data-state={state}><CircleAlert size={20} /><div><strong>Your session has ended</strong><p>Scan the QR on the clamp again (or enter the Clamp ID) and confirm your registration to check the payment.</p></div><Link className="action-link" href="/pay">Find my fine</Link></div>;
  }
  return (
    <div className="payment-result" data-state={state} aria-live="polite">
      <Loader2 size={20} className="spin" />
      <div>
        <strong>{state === "PROCESSING" ? "Your bank is processing the payment" : "Confirming your payment"}</strong>
        <p>{timedOut ? "This is taking longer than usual. You can safely close this page; the payment is recorded as soon as Stripe confirms it." : "Please keep this page open. This usually takes a few seconds."}</p>
      </div>
      {timedOut && <Link className="action-link" href="/pay/session">Check again</Link>}
    </div>
  );
}
