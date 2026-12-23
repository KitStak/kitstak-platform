# Final verification report

**Status: Not started.** Written only when every requirement in [`TARGET.md`](TARGET.md) has reached VERIFIED
COMPLETE or has a documented, accepted limitation. The directive (section 3.3) lists the 25 parts it must contain.

Progress so far is in [`COMPLIANCE_MATRIX.md`](COMPLIANCE_MATRIX.md). On December 23, 2026, at `main` `5b3f68c5`,
122 of 182 rows are VERIFIED COMPLETE, 21 are IMPLEMENTED, 37 PARTIALLY IMPLEMENTED, 1 MISSING and 1 NOT REVIEWED.
PR CI is green on that commit and the nightly suites passed on it (Actions run 51326609063).

The report cannot be written yet: sixty rows are not verified. What each one waits for is in its matrix row. The
choices and steps that are the owner's are in
[`OWNER_REVIEW.md`](OWNER_REVIEW.md): the release steps, OR-116 for the seven rows held at IMPLEMENTED, and OR-117
to OR-142 from the fan-out. Nothing merged in the fan-out has been deployed, and none of its migrations has run on
a hosted database.
