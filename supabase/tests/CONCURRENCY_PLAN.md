# Deployment edit and payment settlement concurrency test

Run this only against a disposable local PostgreSQL database with migration 011 applied. Do not run it against Staging or Production. Use two independent SQL sessions and one fresh `LOCKED` deployment whose development simulation switch is enabled inside the disposable database.

## Case A: edit obtains the clamp lock first

1. In session A, begin a transaction and call `update_clamp_deployment` with a changed registration, a new token hash/ciphertext, and a new expiry. Pause before commit while session A holds its locks.
2. In session B, call `settle_simulated_payment_dev_only` with the old token and old registration. It should wait on the clamp row.
3. Commit session A.
4. Session B should resume, fail to find the old token hash after rechecking it under lock, and make no payment or clamp change.
5. Confirm that the new vehicle registration and new pending session remain, the old token no longer resolves, the payment amount equals the edited fine, and the clamp remains `LOCKED`.

## Case B: settlement obtains the clamp lock first

1. In session B, begin settlement for the current token and matching registration. Pause before commit while session B holds its locks.
2. In session A, call `update_clamp_deployment` for the same clamp. It should wait on the clamp row.
3. Commit session B.
4. Session A should resume and reject the edit because the payment is now `PAID` and the clamp is `PAID_AWAITING_REMOVAL`.
5. Confirm exactly one receipt number and paid transition, unchanged vehicle details, payment amount equal to the fine, and no second settlement activity record.

Repeat each case with the sessions started in close succession. The expected lock order in both RPCs is clamp, vehicle, payment; no deadlock is expected. A serialization failure/deadlock, duplicate receipt, mismatched payment/fine amount, stale-token settlement, or partial status change fails the test.

This plan is not an executed test result. It requires two concurrent sessions and a disposable PostgreSQL environment; the pgTAP transaction suite alone does not exercise these races.
