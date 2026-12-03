# QuickBooks Online answers for the sync tests

Answers in the shapes Intuit documents for the Accounting API v3 (minor version 75), OAuth 2.0
and webhooks. They were written from Intuit's published examples, not captured from a live
sandbox: no QuickBooks sandbox keys were available when Phase 8 was built. `qbo.live.test.ts`
runs the same calls against a real sandbox company when the `QBO_*` secrets are set; refresh
these files from it when that suite first runs.

`fault-required-param.json` is what the first live sandbox run (2026-12-02) answered to a sparse
Deposit update without DepositToAccountRef. `trial-balance-sections.json` is written in Intuit's
documented report shape with the variants a real company returns: nested Section rows with headers
and summaries, ColKey metadata, a sub account, a comma in an amount, a row with both columns, and the
grand total.

`fault-duplicate-number.json` carries the Detail the second live run (2026-12-02) answered when it
created an account whose number an earlier run's account held; the code and Message are Intuit's
documented business validation fault.
