# Architecture program

The work to bring the platform to the target architecture, run under [`DIRECTIVE.md`](DIRECTIVE.md) against [`BRIEF.md`](BRIEF.md). Start here in
every session, then read [`EXECUTION_LOG.md`](EXECUTION_LOG.md) for the current state and the next task.

| Doc                                                            | What it is                                                                                                            | Status      |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ----------- |
| [`DIRECTIVE.md`](DIRECTIVE.md)                                 | How the work is run and accepted (verbatim from the owner)                                                            | Approved    |
| [`BRIEF.md`](BRIEF.md)                                         | The KitStak Enterprise Architecture Brief, the governing spec                                                         | Approved    |
| [`TARGET.md`](TARGET.md)                                       | The target architecture, with requirement ids                                                                         | Approved    |
| [`CURRENT_STATE.md`](CURRENT_STATE.md)                         | How the platform works today, and the findings (AF-n)                                                                 | Live        |
| [`ENTITY_REGISTRY.md`](ENTITY_REGISTRY.md)                     | Every shared entity, its owner and writers, and the data ownership matrix (T-15)                                      | Live        |
| [`CAPABILITY_REGISTRY.md`](CAPABILITY_REGISTRY.md)             | The application dependency graph, manifest registry and capability registry (T-16)                                    | Live        |
| [`INTEGRATION_MATRIX.md`](INTEGRATION_MATRIX.md)               | Every cross-app flow, the event catalogue and the event contract design (T-17)                                        | Live        |
| [`SUBSCRIPTION_LIFECYCLE.md`](SUBSCRIPTION_LIFECYCLE.md)       | The subscription lifecycle and the standalone workflow matrix (T-18)                                                  | Live        |
| [`CONFIGURATION_MATRIX.md`](CONFIGURATION_MATRIX.md)           | What the 64 configuration tests check, with roles, scopes and negative cases (T-19)                                   | Live        |
| [`PERMISSION_REGISTRY.md`](PERMISSION_REGISTRY.md)             | The permission registry, role templates, authorization policy and role regression test plan (T-20)                    | Live        |
| [`READINESS.md`](READINESS.md)                                 | The technical debt register, data migration and reconciliation strategy, and production readiness (T-21)              | Live        |
| [`ENTITLEMENT_ACTIVATION.md`](ENTITLEMENT_ACTIVATION.md)       | Entitlement enforcement apart from billing: preview verification, manual entitlements, activation and rollback (T-27) | Live        |
| [`COMPLIANCE_MATRIX.md`](COMPLIANCE_MATRIX.md)                 | Status of every requirement                                                                                           | Live        |
| [`ROADMAP.md`](ROADMAP.md)                                     | Prioritized tasks (T-n)                                                                                               | Approved    |
| [`DECISIONS.md`](DECISIONS.md)                                 | Decision records (ADR-n)                                                                                              | Live        |
| [`EXECUTION_LOG.md`](EXECUTION_LOG.md)                         | What has been done, and where to resume                                                                               | Live        |
| [`BLOCKERS.md`](BLOCKERS.md)                                   | What needs a human (B-n)                                                                                              | Live        |
| [`OWNER_REVIEW.md`](OWNER_REVIEW.md)                           | Choices made for the owner during autonomous execution, and owner-only actions (OR-n, OA-n)                           | Live        |
| [`VERIFICATION.md`](VERIFICATION.md)                           | Verification results (V-n)                                                                                            | Live        |
| [`evidence/`](evidence/)                                       | Evidence indexes per task                                                                                             | Live        |
| [`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md) | The final acceptance report                                                                                           | Not started |

**Merge order.** These files arrive in separate PRs and later ones link files that earlier ones add. Merge #214 (the
baseline), then #226 (T-15), then #228 (T-16), then #227 (T-21), #229 (T-17), #231 (T-18), #232 (T-19) and #233
(T-20) in any order, then #235 (this index and the bookkeeping) last, so every link above resolves.

**Rules that matter most:** no production code, schema or migration change before the owner approved the audit and roadmap (ADR-007; approved on 2026-12-10, ADR-008); no task is complete without evidence and an independent review; never weaken a test or a
security control to pass; never write to production; one fix or feature per PR, as the root `CLAUDE.md` says.
