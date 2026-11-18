import DriverShell from "../../DriverShell";
import CheckoutStatusPoller from "./CheckoutStatusPoller";

export const dynamic = "force-dynamic";

/** Stripe success_url. Shows only what the database says, polled via /api/pay/status. */
export default function CheckoutReturnPage() {
  return (
    <DriverShell>
      <p className="eyebrow">Driver payment</p>
      <h1>Payment status</h1>
      <CheckoutStatusPoller />
    </DriverShell>
  );
}
