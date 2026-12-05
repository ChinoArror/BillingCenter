# Changes

## 0.1.0-alpha.3 (unreleased, not published)

Restore the Meter and Reset Card APIs now that the Billing Worker serves them:
`meterBalance`, `reserveMeter`, `commitMeter`, `releaseMeter` (`/v1/meters/*`, App service token and `meter:report` scope),
`resetCards` (`/v1/me/reset-cards`) and `redeemReset` (`/v1/resets/redeem`). Commands send `operation_id` as the
`Idempotency-Key`. Contract-tested against the real Billing Worker handler.

## 0.1.0-alpha.2 (unreleased)

Use the attachment lifecycle methods for storage. Keep Meter and Reset APIs out of the SDK until their Worker routes exist. Checkout and Portal require the same-origin Billing browser client.

## 0.1.0-alpha.1

Initial locally packaged client and transport contract for the V2.4 integration fixtures.
