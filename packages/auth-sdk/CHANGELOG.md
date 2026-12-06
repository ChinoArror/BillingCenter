# Changes

## 0.1.0-alpha.4 (unreleased, not published)

Multi-account support: `authorizeUrl` accepts `prompt` (`select_account`, `login`, `none`); new browser helpers
`accountHint`, `checkActiveAccount`, `watchActiveAccount` and `accountChooserUrl`. Existing calls are unchanged.

## 0.1.0-alpha.3 (2026-12-06, GitHub Packages, tag alpha)

`verifyUserToken` accepts the `meter:report` and `ai:generate` scopes and types the session assurance fields
`acr` (`aal1`/`aal2`) and `amr` returned by AuthCenter introspection.

## 0.1.0-alpha.2 (unreleased)

Match the App-scoped revocation contract and add verified service identity, scope and App access helpers.

## 0.1.0-alpha.1

Initial locally packaged client and transport contract for the V2.4 integration fixtures.
