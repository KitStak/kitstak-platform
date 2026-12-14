# Evidence index

**Status: Live.** Text indexes only. Screenshots, traces, videos and raw logs are attached to the PR or kept as CI
artifacts, never committed (ADR-002).

One file per task: `evidence/<area>/<task-id>.md`, where area is one of `platform-core`, `portal`, `wms`, `crm`,
`projects`, `pulse`, `crew`, `ledger`, `cross-application`, `authorization`, `subscription-configurations`,
`final-validation`.

Each file lists, for every verification scenario:

| Field                | Example                                                |
| -------------------- | ------------------------------------------------------ |
| Task                 | T-02                                                   |
| Requirement          | AZ-16                                                  |
| App or service       | WMS                                                    |
| Scenario             | Supervisor tries to save a role with a right they lack |
| Expected             | Refused with 403; role unchanged                       |
| Actual               | What happened                                          |
| Org configuration    | Seed org, default settings                             |
| Subscription         | WMS only                                               |
| Role and permissions | Supervisor (system role)                               |
| Environment          | Local, production build, seeded Postgres               |
| Revision             | Commit sha                                             |
| Evidence location    | PR link to the attachment, or CI run and artifact name |
| Automated tests      | Test file and the run that passed                      |
| Status               | Pending review, verified, rejected                     |
| Reviewer             | The independent reviewer (never the implementer)       |

- [T-06 Tenant isolation](platform-core/T-06.md)
- [T-09 Capability enforcement](platform-core/T-09.md)
- [T-10 Job links and units](cross-application/T-10.md)
- [F-28 Connected records](crm/F-28.md)
- [F-29 Client handoff](cross-application/F-29.md)
- [T-22 Package boundaries](platform-core/T-22.md)
- [T-23 Warehouse bill delivery](cross-application/T-23.md)
