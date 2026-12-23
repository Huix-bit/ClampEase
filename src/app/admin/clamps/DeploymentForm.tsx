"use client";

import { useActionState, useState } from "react";
import { formatRM, todayInKualaLumpur } from "@/lib/format";
import { submitWithoutReset } from "@/lib/form-submit";
import type { ActionState, DeployableClamp, FineType } from "@/lib/types";
import { isAutomaticSummary, VEHICLE_FIELD_LIMITS, vehicleSummary } from "@/lib/vehicle-info";

type DeploymentFormData = {
  fineTypeId: string | null;
  vehicleRegistration: string;
  vehicleDetails: string;
  /** Migration 021; null/empty for deployments recorded before it. */
  parkingNo?: string | null;
  vehicleBrand?: string | null;
  vehicleModel?: string | null;
  vehicleColour?: string | null;
  deploymentDate: string;
};

/** Suggestions only: any brand or colour can be typed. */
const COMMON_BRANDS = ["Perodua", "Proton", "Honda", "Toyota", "Nissan", "Mazda", "Mitsubishi", "Hyundai", "Kia", "BMW", "Mercedes-Benz", "Volkswagen", "Ford", "Isuzu", "Suzuki", "BYD", "Chery", "Tesla"];
const COMMON_COLOURS = ["White", "Black", "Silver", "Grey", "Red", "Blue", "Brown", "Green", "Yellow", "Orange", "Gold", "Maroon"];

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
  const submit = (formData: FormData) => { setDismissError(false); formAction(formData); };
  const [clampId, setClampId] = useState(clamps[0]?.id ?? "");
  const [fineTypeId, setFineTypeId] = useState(initial.fineTypeId ?? "");
  // Every field is controlled: React 19 resets uncontrolled fields after a form action,
  // which wiped the typed Parking no., plate and date whenever the server rejected the form.
  const [parkingNo, setParkingNo] = useState(initial.parkingNo ?? "");
  const [vehicleRegistration, setVehicleRegistration] = useState(initial.vehicleRegistration);
  const [deploymentDate, setDeploymentDate] = useState(initial.deploymentDate);
  // No date after today in Kuala Lumpur; the server enforces the same rule. Fixed at first render so
  // server and client markup agree.
  const [maxDate] = useState(() => todayInKualaLumpur());
  const [vehicle, setVehicle] = useState({
    brand: initial.vehicleBrand ?? "", model: initial.vehicleModel ?? "", colour: initial.vehicleColour ?? "",
  });
  // The summary follows brand/model/colour until the officer writes their own text.
  // Details recorded before Migration 021 differ from the (empty) summary, so they are kept as typed.
  const [customDetails, setCustomDetails] = useState(() => {
    const details = initial.vehicleDetails.trim();
    return details && !isAutomaticSummary(details, initial.vehicleBrand, initial.vehicleModel, initial.vehicleColour) ? details : null;
  });
  const autoDetails = vehicleSummary(vehicle.brand, vehicle.model, vehicle.colour);
  const setVehicleField = (key: keyof typeof vehicle) => (event: React.ChangeEvent<HTMLInputElement>) =>
    setVehicle((current) => ({ ...current, [key]: event.target.value }));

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
    <form action={submit} onSubmit={submitWithoutReset(submit)} onChange={() => setDismissError(true)} className="deployment-form">
      <div className="form-grid">
        {editing
          ? <div className="field-group"><label htmlFor="clampCodeReadOnly">Clamp ID</label><input id="clampCodeReadOnly" value={clampCode} readOnly /></div>
          : <div className="field-group"><label htmlFor="clampId">Clamp ID</label><select id="clampId" name="clampId" value={clampId} onChange={(event) => setClampId(event.target.value)} required>{clamps.map((clamp) => <option value={clamp.id} key={clamp.id}>{clamp.clampCode}</option>)}</select></div>}
        <div className="field-group"><label htmlFor="deviceIdReadOnly">Device ID</label><input id="deviceIdReadOnly" value={shownDevice || "Not assigned"} readOnly /></div>
        <div className="field-group"><label htmlFor="parkingNo">Parking no. <span>(optional)</span></label><input id="parkingNo" name="parkingNo" value={parkingNo} onChange={(event) => setParkingNo(event.target.value)} placeholder="e.g. B-12" autoCapitalize="characters" autoComplete="off" maxLength={VEHICLE_FIELD_LIMITS.parkingNo} /></div>
        <div className="field-group"><label htmlFor="vehicleRegistration">Vehicle registration / plate number</label><input id="vehicleRegistration" name="vehicleRegistration" value={vehicleRegistration} onChange={(event) => setVehicleRegistration(event.target.value)} autoCapitalize="characters" autoComplete="off" maxLength={20} required /></div>
        <div className="field-group"><label htmlFor="vehicleBrand">Vehicle brand</label><input id="vehicleBrand" name="vehicleBrand" value={vehicle.brand} onChange={setVehicleField("brand")} list="vehicle-brand-options" placeholder="e.g. Perodua" autoCapitalize="words" autoComplete="off" maxLength={VEHICLE_FIELD_LIMITS.vehicleBrand} required /></div>
        <div className="field-group"><label htmlFor="vehicleModel">Vehicle model</label><input id="vehicleModel" name="vehicleModel" value={vehicle.model} onChange={setVehicleField("model")} placeholder="e.g. Myvi" autoCapitalize="words" autoComplete="off" maxLength={VEHICLE_FIELD_LIMITS.vehicleModel} required /></div>
        <div className="field-group"><label htmlFor="vehicleColour">Vehicle colour</label><input id="vehicleColour" name="vehicleColour" value={vehicle.colour} onChange={setVehicleField("colour")} list="vehicle-colour-options" placeholder="e.g. White" autoCapitalize="words" autoComplete="off" maxLength={VEHICLE_FIELD_LIMITS.vehicleColour} required /></div>
        <div className="field-group"><label htmlFor="vehicleDetails">Vehicle details <span>(summary)</span></label><input id="vehicleDetails" name="vehicleDetails" value={customDetails ?? autoDetails} onChange={(event) => setCustomDetails(event.target.value.trim() ? event.target.value : null)} aria-describedby="vehicleDetailsHint" autoComplete="off" maxLength={VEHICLE_FIELD_LIMITS.vehicleDetails} /><small id="vehicleDetailsHint" className="field-hint">{customDetails === null ? "Filled in from brand, model and colour." : "Your own text is kept. Clear it to use brand, model and colour."} Shown to the driver.</small></div>
        <datalist id="vehicle-brand-options">{COMMON_BRANDS.map((brand) => <option value={brand} key={brand} />)}</datalist>
        <datalist id="vehicle-colour-options">{COMMON_COLOURS.map((colour) => <option value={colour} key={colour} />)}</datalist>
        <div className="field-group field-wide"><label htmlFor="fineTypeId">Fine type</label><select id="fineTypeId" name="fineTypeId" value={fineTypeId} onChange={(event) => setFineTypeId(event.target.value)} required>
          <option value="" disabled>Select a fine type</option>
          {/* A since-deactivated fine type can still be kept (the server keeps the recorded fine). */}
          {editing && initial.fineTypeId && recordedFine && !fineTypes.some((fine) => fine.id === initial.fineTypeId) && <option value={initial.fineTypeId}>Current fine (no longer offered) · {formatRM(recordedFine.amount)}</option>}
          {fineTypes.map((fine) => <option value={fine.id} key={fine.id}>{fine.code} · {fine.description} · {formatRM(fine.amountRm)}</option>)}
        </select></div>
        <div className="field-group field-wide"><label htmlFor="fineDescriptionReadOnly">Fine description <span>(from the fine type)</span></label><textarea id="fineDescriptionReadOnly" value={fineDescription} rows={2} readOnly /></div>
        <div className="field-group"><label htmlFor="fineAmountReadOnly">Fine amount <span>(from the fine type)</span></label><input id="fineAmountReadOnly" value={fineAmount === undefined ? "" : formatRM(fineAmount)} readOnly /></div>
        <div className="field-group"><label htmlFor="deploymentDate">Deployment date</label><input id="deploymentDate" name="deploymentDate" type="date" value={deploymentDate} onChange={(event) => setDeploymentDate(event.target.value)} max={maxDate} required /></div>
        <div className="field-group"><label htmlFor="officerReadOnly">Responsible officer</label><input id="officerReadOnly" value={officerName} readOnly /></div>
      </div>
      {editing && !initial.fineTypeId && <p className="lock-note">This deployment was recorded before fine types existed. Choose the matching fine type to save changes.</p>}
      {state.error && !dismissError && <p className="form-error" role="alert">{state.error}</p>}
      <div className="form-footer"><p>{editing ? "Keeping the fine type keeps the recorded amount." : "A new deployment starts as Available until physical LOCK is recorded."}</p><button className="action-link" type="submit" disabled={pending}>{pending ? "Saving..." : editing ? "Save changes" : "Deploy clamp"}</button></div>
    </form>
  );
}
