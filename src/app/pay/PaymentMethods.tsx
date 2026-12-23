import { CreditCard, Info, Landmark } from "lucide-react";

/**
 * Information only: Stripe Checkout offers both methods on its own page, from
 * the unchanged payment_method_types. Nothing here is selectable.
 */
export default function PaymentMethods() {
  return (
    <div className="pay-methods">
      <p className="pay-methods-title" id="pay-methods-title">Accepted payment methods</p>
      <ul className="pay-method-tiles" aria-labelledby="pay-methods-title">
        <li className="pay-method-tile">
          <span className="pay-method-icon" aria-hidden="true"><CreditCard size={20} /></span>
          <span><span className="pay-method-name">Card</span><span className="pay-method-desc">Debit or credit card</span></span>
        </li>
        <li className="pay-method-tile">
          <span className="pay-method-icon" aria-hidden="true"><Landmark size={20} /></span>
          <span><span className="pay-method-name">FPX</span><span className="pay-method-desc">Malaysian online banking</span></span>
        </li>
      </ul>
      <p className="pay-methods-note"><Info size={14} aria-hidden="true" /> You choose Card or FPX on the next screen, Stripe&apos;s secure checkout.</p>
    </div>
  );
}
