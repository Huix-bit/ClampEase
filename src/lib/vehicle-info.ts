import { OpError } from "@/lib/errors";
import { cleanText } from "@/lib/registration";

/**
 * Structured vehicle details on a deployment (Migration 021). Limits match the
 * CHECK constraints on public.vehicle_records and the deploy/update RPCs.
 */
export const VEHICLE_FIELD_LIMITS = {
  parkingNo: 20,
  vehicleBrand: 40,
  vehicleModel: 60,
  vehicleColour: 30,
  vehicleDetails: 240,
} as const;

export interface VehicleInfoInput {
  parkingNo?: string | null;
  vehicleBrand?: string | null;
  vehicleModel?: string | null;
  vehicleColour?: string | null;
  vehicleDetails?: string | null;
}

export interface VehicleInfo {
  /** Optional: not every clamping location has a numbered bay. */
  parkingNo: string | null;
  vehicleBrand: string;
  vehicleModel: string;
  vehicleColour: string;
  /** Free-text summary kept for older screens and the driver page. */
  vehicleDetails: string;
}

const NAME = /^[\p{L}\p{N}][\p{L}\p{N} .'&/()+-]*$/u;
const PARKING = /^[A-Z0-9][A-Z0-9 ./-]*$/;

function tidy(value: string | null | undefined) {
  return cleanText(value ?? "").replace(/\s+/g, " ");
}

/**
 * One spelling for a colour everywhere (form, summary, staff pages, Telegram):
 * each word capitalised, e.g. "white" or "WHITE" -> "White", "dark blue" -> "Dark Blue".
 */
export function colourName(value: string | null | undefined) {
  return tidy(value).toLowerCase().replace(/(^|[\s/(+-])(\p{L})/gu, (_match, lead: string, letter: string) => lead + letter.toUpperCase());
}

/** "Perodua Myvi, White": the summary stored in vehicle_details when the officer leaves it empty. */
export function vehicleSummary(brand: string | null | undefined, model: string | null | undefined, colour: string | null | undefined) {
  const name = [tidy(brand), tidy(model)].filter(Boolean).join(" ");
  return [name, colourName(colour)].filter(Boolean).join(", ");
}

/** True when `details` is the automatic summary, also as written before colours were capitalised. */
export function isAutomaticSummary(details: string, brand: string | null | undefined, model: string | null | undefined, colour: string | null | undefined) {
  return tidy(details).toLowerCase() === vehicleSummary(brand, model, colour).toLowerCase();
}

/** Validates and normalises the vehicle fields of a deployment form. Throws OpError with a user-facing message. */
export function cleanVehicleInfo(input: VehicleInfoInput): VehicleInfo {
  const parkingNo = tidy(input.parkingNo).toUpperCase();
  const vehicleBrand = tidy(input.vehicleBrand);
  const vehicleModel = tidy(input.vehicleModel);
  const vehicleColour = colourName(input.vehicleColour);

  if (parkingNo && (parkingNo.length > VEHICLE_FIELD_LIMITS.parkingNo || !PARKING.test(parkingNo))) {
    throw new OpError(`Enter a parking no. of up to ${VEHICLE_FIELD_LIMITS.parkingNo} letters, numbers, spaces, "-", "/" or ".".`);
  }
  const named: Array<[string, string, number]> = [
    ["vehicle brand", vehicleBrand, VEHICLE_FIELD_LIMITS.vehicleBrand],
    ["vehicle model", vehicleModel, VEHICLE_FIELD_LIMITS.vehicleModel],
    ["vehicle colour", vehicleColour, VEHICLE_FIELD_LIMITS.vehicleColour],
  ];
  for (const [label, value, max] of named) {
    if (!value) throw new OpError(`Enter the ${label}.`);
    if (value.length > max) throw new OpError(`The ${label} must be ${max} characters or fewer.`);
    if (!NAME.test(value)) throw new OpError(`The ${label} can contain letters, numbers, spaces and . ' & / ( ) + - only.`);
  }

  const details = tidy(input.vehicleDetails);
  if (details.length > VEHICLE_FIELD_LIMITS.vehicleDetails) {
    throw new OpError(`Vehicle details must be ${VEHICLE_FIELD_LIMITS.vehicleDetails} characters or fewer.`);
  }
  return {
    parkingNo: parkingNo || null,
    vehicleBrand,
    vehicleModel,
    vehicleColour,
    vehicleDetails: details || vehicleSummary(vehicleBrand, vehicleModel, vehicleColour),
  };
}
