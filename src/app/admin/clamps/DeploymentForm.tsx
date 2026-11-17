"use client";

import { useActionState, useState } from "react";
import { formatRM } from "@/lib/format";
import type { ActionState, DeployableClamp, FineType } from "@/lib/types";

type DeploymentFormData = {
  fineTypeId: string | null;
  vehicleRegistration: string;
  vehicleDetails: string;
  deploymentDate: string;
};

type DeploymentAction = (previous: ActionState, formData: FormData) => Promise<ActionState>;

/**
 * OFFICER deployment form. Only the clamp, fine type, vehicle and date are
 * submitted: the fine description and amount are shown read-only and the server
 * takes them from the fine type; the responsible officer is the signed-in OFFICER.
 */
export default function DeploymentForm({ action, initial, fineTypes, officerName, clamps = [], clampCode, deviceId, recordedFine, editing = false }: {
  action: DeploymentAction;
  initial: DeploymentFormData;
  fineTypes: Pick<FineType, "id" | "code" | "description" | "amountRm">[];
  officerName: string;
  clamps?: DeployableClamp[];
  clampCode?: string;
  deviceId?: string | null;
  /** Edit mode: the fine recorded on this deployment (kept while its fine type is unchanged). */
  recordedFine?: { description: string; amount: number };
  editing?: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  const [dismissError, setDismissError] = useState(false);
  const [clampId, setClampId] = useState(clamps[0]?.id ?? "");
  const [fineTypeId, setFineTypeId] = useState(initial.fineTypeId ?? "");

  const chosenClamp = clamps.find((clamp) => clamp.id === clampId);
  const chosenFine = fineTypes.find((fine) => fine.id === fineTypeId);
  const keepsRecordedFine = editing && recordedFine && fineTypeId === (initial.fineTypeId ?? "");
  const fineDescription = keepsRecordedFine ? recordedFine.description : chosenFine?.description ?? "";
  const fineAmount = keepsRecordedFine ? recordedFine.amount : chosenFine?.amountRm;
  const shownDevice = editing ? deviceId : chosenClamp?.deviceId;

  if (!editing && clamps.length === 0) {
    return <p className="empty-state">No clamps are available to deploy. An administrator must add clamps to the inventory, or a released clamp must be returned to service.</p>;
  }

  return (
    <form action={(formData) => { setDismissError(false); formAction(formData); }} onChange={() => setDismissError(true)} className="deployment-form">
      <div className="form-grid">
        {editing
          ? <div className="field-group"><label htmlFor="clampCodeReadOnly">Clamp ID</label><input id="clampCodeReadOnly" value={clampCode} readOnly /></div>
          : <div className="field-group"><label htmlFor="clampId">Clamp ID</label><select id="clampId" name="clampId" value={clampId} onChange={(event) => setClampId(event.target.value)} required>{clamps.map((clamp) => <option value={clamp.id} key={clamp.id}>{clamp.clampCode}</option>)}</select></div>}
        <div className="field-group"><label htmlFor="deviceIdReadOnly">Device ID</label><input id="deviceIdReadOnly" value={shownDevice || "Not assigned"} readOnly /></div>
        <div className="field-group"><label htmlFor="vehicleRegistration">Vehicle registration</label><input id="vehicleRegistration" name="vehicleRegistration" defaultValue={initial.vehicleRegistration} autoCapitalize="characters" maxLength={20} required /></div>
        <div className="field-group"><label htmlFor="vehicleDetails">Vehicle details</label><input id="vehicleDetails" name="vehicleDetails" defaultValue={initial.vehicleDetails} placeholder="Make, model and colour" maxLength={240} required /></div>
        <div className="field-group field-wide"><label htmlFor="fineTypeId">Fine type</label><select id="fineTypeId" name="fineTypeId" value={fineTypeId} onChange={(event) => setFineTypeId(event.target.value)} required>
          <option value="" disabled>Select a fine type</option>
          {/* A since-deactivated fine type can still be kept (the server keeps the recorded fine). */}
          {editing && initial.fineTypeId && recordedFine && !fineTypes.some((fine) => fine.id === initial.fineTypeId) && <option value={initial.fineTypeId}>Current fine (no longer offered) · {formatRM(recordedFine.amount)}</option>}
          {fineTypes.map((fine) => <option value={fine.id} key={fine.id}>{fine.code} · {fine.description} · {formatRM(fine.amountRm)}</option>)}
        </select></div>
        <div className="field-group field-wide"><label htmlFor="fineDescriptionReadOnly">Fine description <span>(from the fine type)</span></label><textarea id="fineDescriptionReadOnly" value={fineDescription} rows={2} readOnly /></div>
        <div className="field-group"><label htmlFor="fineAmountReadOnly">Fine amount <span>(from the fine type)</span></label><input id="fineAmountReadOnly" value={fineAmount === undefined ? "" : formatRM(fineAmount)} readOnly /></div>
        <div className="field-group"><label htmlFor="deploymentDate">Deployment date</label><input id="deploymentDate" name="deploymentDate" type="date" defaultValue={initial.deploymentDate} required /></div>
        <div className="field-group"><label htmlFor="officerReadOnly">Responsible officer</label><input id="officerReadOnly" value={officerName} readOnly /></div>
      </div>
      {editing && !initial.fineTypeId && <p className="lock-note">This deployment was recorded before fine types existed. Choose the matching fine type to save changes.</p>}
      {state.error && !dismissError && <p className="form-error" role="alert">{state.error}</p>}
      <div className="form-footer"><p>{editing ? "Keeping the fine type keeps the recorded amount." : "A new deployment starts as Available until physical LOCK is recorded."}</p><button className="action-link" type="submit" disabled={pending}>{pending ? "Saving..." : editing ? "Save changes" : "Register clamp"}</button></div>
    </form>
  );
}
