import type { AlertType, ClampStatus, PaymentMethod, PaymentStatus, StaffRole } from "@/lib/types";

export const PAYMENT_SUCCESS_MESSAGE =
  "Your payment has been received successfully. Please wait for the officer to verify your payment and manually remove the wheel clamp.";

export const PLATE_MISMATCH_MESSAGE =
  "The vehicle registration number does not match our records. Please check and try again.";

export const VERIFY_DESCRIPTION =
  "Please enter your vehicle registration number to view the fine details associated with this wheel clamp.";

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
  if (method === "SIMULATED" || simulated) return "Simulated payment (prototype)";
  if (stripeReference && method === "FPX") return "FPX / Online Banking (Stripe)";
  if (stripeReference && method === "CARD") return "Credit or debit card (Stripe)";
  if (stripeReference) return "Online payment (Stripe)";
  if (method === "FPX") return "FPX / Online Banking";
  if (method === "DUITNOW_QR") return "DuitNow QR";
  if (method === "CARD") return "Credit or debit card";
  return "—";
}

export function roleLabel(role: StaffRole) {
  return role === "ADMIN" ? "Administrator" : "Officer";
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
    PROFILE_UPDATED: "Settings updated",
  };
  return labels[action] ?? action;
}
