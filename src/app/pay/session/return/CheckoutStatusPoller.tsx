"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import PaymentStatus from "../../PaymentStatus";

type State = "PAID" | "FAILED" | "PROCESSING" | "PENDING" | "EXPIRED" | "INVALID" | "UNAVAILABLE";

const POLL_MS = 2500;
const GIVE_UP_MS = 3 * 60 * 1000;
const FINAL: ReadonlySet<State> = new Set(["PAID", "FAILED", "EXPIRED", "INVALID"]);

/**
 * Asks the server (which reads the database) until the signed webhook has
 * recorded the result. The Stripe redirect itself is never treated as proof
 * of payment, and /api/pay/status returns a status only. On a final status the
 * page is refreshed once so the server, from the verified session, renders the
 * next step (for PAID: the receipt link).
 *
 * The live region stays mounted while its content changes, so every change of
 * status is announced.
 */
export default function CheckoutStatusPoller({ initial = "PENDING" }: { initial?: "PENDING" | "PROCESSING" }) {
  const router = useRouter();
  const [state, setState] = useState<State>(initial);
  const [timedOut, setTimedOut] = useState(false);
  const [round, setRound] = useState(0);
  const refreshed = useRef(false);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = Date.now();
    async function poll() {
      let next: State | undefined;
      try {
        const response = await fetch("/api/pay/status", { cache: "no-store" });
        next = ((await response.json()) as { state?: State }).state;
      } catch {
        /* keep polling */
      }
      if (stopped) return;
      if (next) setState(next);
      if (next && FINAL.has(next)) {
        if (!refreshed.current) {
          refreshed.current = true;
          router.refresh();
        }
        return;
      }
      if (Date.now() - started > GIVE_UP_MS) {
        setTimedOut(true);
        return;
      }
      timer = setTimeout(poll, POLL_MS);
    }
    void poll();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [round, router]);

  function checkAgain() {
    setTimedOut(false);
    setRound((value) => value + 1);
  }

  return (
    <div className="status-live" aria-live="polite" aria-atomic="true">
      {state === "PAID" ? (
        <PaymentStatus tone="success" title="Payment confirmed" announce={false}
          action={<Link className="secondary-button" href="/pay/session">Open payment summary</Link>}>
          <p>Stripe has confirmed your payment. Loading your receipt…</p>
        </PaymentStatus>
      ) : state === "FAILED" ? (
        <PaymentStatus tone="error" title="Payment did not go through" announce={false}
          action={<Link className="action-link" href="/pay/session">Try again</Link>}>
          <p>You have not been charged for this attempt.</p>
        </PaymentStatus>
      ) : state === "EXPIRED" || state === "INVALID" ? (
        <PaymentStatus tone="warning" title="Your session has ended" announce={false}
          action={<Link className="action-link" href="/pay">Find my fine</Link>}>
          <p>Scan the QR on the clamp again (or enter the Clamp ID) and confirm your registration to check the payment.</p>
        </PaymentStatus>
      ) : (
        <PaymentStatus tone={timedOut ? "info" : "pending"} announce={false}
          title={state === "PROCESSING" ? "Your bank is processing the payment" : "Confirming your payment"}
          action={timedOut ? <button className="action-link" type="button" onClick={checkAgain}>Check again</button> : undefined}>
          <p>
            {timedOut
              ? "This is taking longer than usual. You can safely close this page; the payment is recorded as soon as Stripe confirms it."
              : state === "UNAVAILABLE"
                ? "We cannot reach the payment records right now. Still trying…"
                : "Please keep this page open. This usually takes a few seconds."}
          </p>
          <p className="payment-status-fineprint">Please do not start another payment while this is in progress.</p>
        </PaymentStatus>
      )}
    </div>
  );
}
