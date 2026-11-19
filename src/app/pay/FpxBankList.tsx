import { DEMO_FPX_BANKS } from "@/lib/payments";

/** Demo mode: FPX bank picker (names only). Every choice opens the fictional demo bank. */
export default function FpxBankList() {
  return (
    <form action="/pay/demo-bank" method="get" className="driver-form">
      <fieldset className="fpx-banks">
        <legend>Choose your bank</legend>
        {DEMO_FPX_BANKS.map((name, index) => (
          <label key={name} className="fpx-bank">
            <input type="radio" name="bank" value={index} required defaultChecked={index === 0} /> {name}
          </label>
        ))}
      </fieldset>
      <button className="action-link" type="submit">Continue to bank</button>
    </form>
  );
}
