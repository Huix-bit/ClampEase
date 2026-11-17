"use client";

import { useActionState } from "react";
import { addClampAction, createFineTypeAction, setFineTypeActiveAction, updateClampDeviceAction, updateFineTypeAction } from "@/lib/actions/catalog";
import type { ActionState } from "@/lib/types";

/** ADMIN-only forms; every server action re-checks ADMIN and the RPCs audit each change. */
function Feedback({ state }: { state: ActionState }) {
  return <>
    {state.error && <p className="form-error" role="alert">{state.error}</p>}
    {state.notice && <p className="lock-note" role="status">{state.notice}</p>}
  </>;
}

export function NewFineTypeForm() {
  const [state, formAction, pending] = useActionState(createFineTypeAction, {});
  return (
    <form action={formAction} className="catalog-form" aria-label="Add fine type">
      <div className="field-group"><label htmlFor="new-fine-code">Code</label><input id="new-fine-code" name="code" placeholder="e.g. LOADING-BAY" pattern="[A-Za-z0-9-]{2,20}" maxLength={20} autoCapitalize="characters" required /></div>
      <div className="field-group catalog-wide"><label htmlFor="new-fine-description">Description</label><input id="new-fine-description" name="description" minLength={5} maxLength={400} required /></div>
      <div className="field-group"><label htmlFor="new-fine-amount">Amount (RM)</label><input id="new-fine-amount" name="amountRm" type="number" min="0" max="100000" step="0.01" required /></div>
      <button className="action-link" type="submit" disabled={pending}>{pending ? "Saving..." : "Add fine type"}</button>
      <Feedback state={state} />
    </form>
  );
}

export function EditFineTypeForm({ id, code, description, amountRm }: { id: string; code: string; description: string; amountRm: number }) {
  const [state, formAction, pending] = useActionState(updateFineTypeAction.bind(null, id), {});
  return (
    <form action={formAction} className="catalog-row-form" aria-label={`Edit ${code}`}>
      <label className="visually-hidden" htmlFor={`fine-description-${id}`}>Description for {code}</label>
      <input id={`fine-description-${id}`} name="description" defaultValue={description} minLength={5} maxLength={400} required />
      <label className="visually-hidden" htmlFor={`fine-amount-${id}`}>Amount for {code} (RM)</label>
      <input id={`fine-amount-${id}`} name="amountRm" type="number" min="0" max="100000" step="0.01" defaultValue={amountRm.toFixed(2)} required />
      <button className="small-action" type="submit" disabled={pending}>{pending ? "Saving..." : "Save"}</button>
      <Feedback state={state} />
    </form>
  );
}

export function FineTypeActiveButton({ id, code, active }: { id: string; code: string; active: boolean }) {
  const [state, formAction, pending] = useActionState(setFineTypeActiveAction.bind(null, id, !active), {});
  return (
    <form action={formAction} className="staff-action" aria-label={`${active ? "Deactivate" : "Reactivate"} ${code}`}>
      <button className="secondary-button" type="submit" disabled={pending}>{pending ? "Saving..." : active ? "Deactivate" : "Reactivate"}</button>
      <Feedback state={state} />
    </form>
  );
}

export function NewClampForm() {
  const [state, formAction, pending] = useActionState(addClampAction, {});
  return (
    <form action={formAction} className="catalog-form" aria-label="Add clamp">
      <div className="field-group"><label htmlFor="new-clamp-code">Clamp ID</label><input id="new-clamp-code" name="clampCode" placeholder="e.g. CE-CLP-009" pattern="[A-Za-z0-9-]{3,20}" maxLength={20} autoCapitalize="characters" required /></div>
      <div className="field-group"><label htmlFor="new-clamp-device">Device ID <span>(optional)</span></label><input id="new-clamp-device" name="deviceId" pattern="[A-Za-z0-9_-]{1,80}" maxLength={80} /></div>
      <button className="action-link" type="submit" disabled={pending}>{pending ? "Saving..." : "Add clamp"}</button>
      <Feedback state={state} />
    </form>
  );
}

export function ClampDeviceForm({ id, clampCode, deviceId, locked }: { id: string; clampCode: string; deviceId: string | null; locked: boolean }) {
  const [state, formAction, pending] = useActionState(updateClampDeviceAction.bind(null, id), {});
  if (locked) return <span>{deviceId || "Not assigned"} <small>(deployed)</small></span>;
  return (
    <form action={formAction} className="catalog-row-form" aria-label={`Device for ${clampCode}`}>
      <label className="visually-hidden" htmlFor={`device-${id}`}>Device ID for {clampCode}</label>
      <input id={`device-${id}`} name="deviceId" defaultValue={deviceId ?? ""} placeholder="Not assigned" pattern="[A-Za-z0-9_-]{1,80}" maxLength={80} />
      <button className="small-action" type="submit" disabled={pending}>{pending ? "Saving..." : "Save"}</button>
      <Feedback state={state} />
    </form>
  );
}
