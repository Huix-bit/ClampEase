import type { ReactNode } from "react";
import { CircleAlert, CircleCheck, CircleX, Info, Loader2 } from "lucide-react";

export type StatusTone = "success" | "error" | "warning" | "pending" | "info";

const ICONS = { success: CircleCheck, error: CircleX, warning: CircleAlert, pending: Loader2, info: Info } as const;

/**
 * One card for every payment state. It only displays what the caller already
 * read from the database; it never decides that a payment happened.
 * `announce` gives the card its own live role; turn it off inside an existing live region.
 */
export default function PaymentStatus({ tone, title, children, action, announce = true }: {
  tone: StatusTone;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  announce?: boolean;
}) {
  const Icon = ICONS[tone];
  const role = !announce ? undefined : tone === "error" ? "alert" : "status";
  return (
    <div className="payment-status" data-tone={tone} role={role}>
      <Icon className={tone === "pending" ? "payment-status-icon spin" : "payment-status-icon"} size={22} aria-hidden="true" />
      <div className="payment-status-body">
        <p className="payment-status-title">{title}</p>
        {children && <div className="payment-status-text">{children}</div>}
      </div>
      {action && <div className="payment-status-action">{action}</div>}
    </div>
  );
}
