import type { AlertType, ClampStatus, PaymentMethod, PaymentStatus } from "@/lib/types";

export function clampStatusLabel(status: ClampStatus) {
  switch (status) {
    case "AVAILABLE":
      return "Available";
    case "LOCKED":
      return "Locked";
    case "PAID_AWAITING_REMOVAL":
      return "Paid — awaiting removal";
    case "RELEASED":
      return "Released";
  }
}

export function paymentStatusLabel(status: PaymentStatus) {
  switch (status) {
    case "PENDING":
      return "Pending";
    case "PAID":
      return "Paid";
    case "FAILED":
      return "Failed";
    case "EXPIRED":
      return "Expired";
  }
}

export function alertTypeLabel(type: AlertType) {
  switch (type) {
    case "VIBRATION_DETECTED":
      return "Vibration Detected";
    case "SUSPECTED_VANDALISM":
      return "Suspected Vandalism";
    case "TAMPER_WIRE_DISCONNECTED":
      return "Tamper Wire Disconnected";
    case "UNAUTHORISED_UNLOCK":
      return "Unauthorised Unlock";
  }
}

export function paymentMethodLabel(method: PaymentMethod | null, simulated: boolean, stripeReference: string | null = null) {
  if (method === "SIMULATED" || simulated) return "Simulated payment";
  if (stripeReference && method === "FPX") return "FPX / Online Banking (Stripe)";
  if (stripeReference && method === "CARD") return "Credit or debit card (Stripe)";
  if (stripeReference) return "Online payment (Stripe)";
  if (method === "FPX") return "FPX / Online Banking";
  if (method === "DUITNOW_QR") return "DuitNow QR";
  if (method === "CARD") return "Credit or debit card";
  return "—";
}

export function actionLabel(action: string) {
  const labels: Record<string, string> = {
    CLAMP_REGISTERED: "Clamp registered",
    CLAMP_DEPLOYED: "Clamp deployed",
    DEVICE_BOOT: "Device started",
    DEVICE_UNLOCK: "Device unlocked",
    DEVICE_SECRET_ISSUED: "Device secret issued",
    DEVICE_SECRET_ROTATED: "Device secret rotated",
    ASSIST_REQUESTED: "Assistance requested",
    PAYMENT_DUPLICATE: "Duplicate payment (refund)",
    PAYMENT_MISMATCH: "Payment mismatch (refund)",
    CHECKOUT_STARTED: "Checkout started",
    ASSIST_ACKNOWLEDGED: "Assistance acknowledged",
    CLAMP_ADDED: "Clamp added to inventory",
    CLAMP_DEVICE_UPDATED: "Device ID changed",
    FINE_TYPE_CREATED: "Fine type added",
    FINE_TYPE_UPDATED: "Fine type edited",
    FINE_TYPE_ACTIVATED: "Fine type reactivated",
    FINE_TYPE_DEACTIVATED: "Fine type deactivated",
    DEPLOYMENT_UPDATED: "Deployment updated",
    CLAMP_LOCKED: "Lock recorded",
    DEVICE_LOCK: "Device lock",
    DEVICE_WAKE: "Wake-up",
    SESSION_REISSUED: "QR session reissued",
    CLAMP_REDEPLOYED: "Marked available",
    PAYMENT_PAID: "Payment received",
    PAYMENT_FAILED: "Payment failed",
    PAYMENT_EXPIRED: "Payment expired",
    ALERT_DETECTED: "Tamper alert",
    ALERT_ACKNOWLEDGED: "Alert acknowledged",
    REMOVAL_CONFIRMED: "Removal confirmed",
    DRIVER_VERIFIED: "Vehicle verified",
    VERIFICATION_FAILED: "Verification failed",
    VERIFICATION_LOCKED: "Driver verification locked",
    CLAMP_QR_ISSUED: "Driver QR issued",
    CLAMP_QR_ROTATED: "Driver QR replaced",
    PROFILE_UPDATED: "Settings updated",
    SETTINGS_UPDATED: "System settings updated",
    STAFF_APPROVED: "Staff approved",
    STAFF_REVOKED: "Staff access revoked",
    STAFF_ROLE_CHANGED: "Staff role changed",
  };
  return labels[action] ?? readableCode(action);
}

/** Fallback for a code without a label: "SOME_NEW_CODE" -> "Some new code". */
function readableCode(code: string) {
  const words = code.toLowerCase().split("_").filter(Boolean).join(" ");
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : code;
}
