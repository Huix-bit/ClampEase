"use client";

import { useActionState, useState } from "react";
import type { ActionState, PublicOfficer } from "@/lib/types";

type DeploymentFormData = {
  vehicleRegistration: string;
  vehicleDetails: string;
  fineDescription: string;
  fineAmount: number;
  deploymentDate: string;
  officerId: string;
};

type DeploymentAction = (previous: ActionState, formData: FormData) => Promise<ActionState>;

export default function DeploymentForm({ action, initial, officers, clampCode, editing = false }: {
  action: DeploymentAction;
  initial: DeploymentFormData;
  officers: PublicOfficer[];
  clampCode?: string;
  editing?: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  const [dismissError, setDismissError] = useState(false);

  return (
    <form action={(formData) => { setDismissError(false); formAction(formData); }} onChange={() => setDismissError(true)} className="deployment-form">
      <div className="form-grid">
        {editing ? <div className="field-group"><label>Clamp ID</label><input value={clampCode} readOnly /></div> : <div className="field-group"><label htmlFor="clampCode">Clamp ID</label><input id="clampCode" name="clampCode" autoCapitalize="characters" maxLength={20} required /></div>}
        <div className="field-group"><label htmlFor="vehicleRegistration">Vehicle registration</label><input id="vehicleRegistration" name="vehicleRegistration" defaultValue={initial.vehicleRegistration} autoCapitalize="characters" maxLength={20} required /></div>
        <div className="field-group"><label htmlFor="vehicleDetails">Vehicle details</label><input id="vehicleDetails" name="vehicleDetails" defaultValue={initial.vehicleDetails} placeholder="Make, model and colour" maxLength={240} required /></div>
        <div className="field-group field-wide"><label htmlFor="fineDescription">Fine description</label><textarea id="fineDescription" name="fineDescription" defaultValue={initial.fineDescription} minLength={5} maxLength={400} rows={3} required /></div>
        <div className="field-group"><label htmlFor="fineAmount">Fine amount (RM)</label><input id="fineAmount" name="fineAmount" type="number" min="0" max="100000" step="0.01" defaultValue={initial.fineAmount} required /></div>
        <div className="field-group"><label htmlFor="deploymentDate">Deployment date</label><input id="deploymentDate" name="deploymentDate" type="date" defaultValue={initial.deploymentDate} required /></div>
        <div className="field-group"><label htmlFor="officerId">Responsible officer</label><select id="officerId" name="officerId" defaultValue={initial.officerId} required>{officers.map((officer) => <option value={officer.id} key={officer.id}>{officer.fullName} · {officer.role}</option>)}</select></div>
        {!editing && <div className="field-group"><label htmlFor="deviceId">Device ID <span>(optional)</span></label><input id="deviceId" name="deviceId" maxLength={80} /></div>}
      </div>
      {state.error && !dismissError && <p className="form-error" role="alert">{state.error}</p>}
      <div className="form-footer"><p>A new deployment starts as Available until physical LOCK is recorded.</p><button className="action-link" type="submit" disabled={pending}>{pending ? "Saving..." : editing ? "Save changes" : "Register clamp"}</button></div>
    </form>
  );
}