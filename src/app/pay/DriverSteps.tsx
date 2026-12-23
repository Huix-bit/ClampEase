import { Check } from "lucide-react";

export type DriverStep = "verify" | "pay" | "receipt";

const STEPS: ReadonlyArray<{ id: DriverStep; label: string }> = [
  { id: "verify", label: "My fine" },
  { id: "pay", label: "Payment" },
  { id: "receipt", label: "Receipt" },
];

/** Three-step progress for the driver journey. Presentation only: it adds no steps. */
export default function DriverSteps({ current, complete = false }: { current: DriverStep; complete?: boolean }) {
  const index = STEPS.findIndex((step) => step.id === current);
  return (
    <ol className="driver-steps" aria-label="Payment progress">
      {STEPS.map((step, i) => {
        const state = i < index || (complete && i === index) ? "done" : i === index ? "current" : "upcoming";
        return (
          <li key={step.id} data-state={state} aria-current={i === index ? "step" : undefined}>
            <span className="driver-step-marker" aria-hidden="true">{state === "done" ? <Check size={13} strokeWidth={3} /> : i + 1}</span>
            <span className="driver-step-label">{step.label}</span>
            {state === "done" && <span className="visually-hidden"> (completed)</span>}
          </li>
        );
      })}
    </ol>
  );
}
