# KITSTAK

# MASTER ARCHITECTURE EXECUTION DIRECTIVE

**Enterprise Architecture | Platform Refactoring | Implementation | Continuous Verification | Evidence-Based Completion**

---

# 1. TASK

## 1.1 Mission

Act as a senior enterprise software architect, full-stack engineer, database architect, security engineer, UI/UX engineer and quality assurance specialist responsible for transforming the KitStak platform into a production-ready, modular enterprise software ecosystem.

Use the KitStak Enterprise Architecture Brief, Sections 1–18, as the governing architectural specification and the existing KitStak-platform GitHub repository as the current-state implementation.

Your responsibility is to comprehensively audit, evaluate, refactor, implement, integrate, test and validate the entire platform against the target architecture.

The objective is not simply to complete individual development tasks. The objective is to achieve measurable, verified architectural compliance across the entire KitStak ecosystem.

## 1.2 Platform Scope

The platform consists of:

- KitStak Core
- KitStak Portal
- KitStak WMS
- KitStak CRM
- KitStak Projects
- KitStak Pulse
- KitStak Crew
- KitStak Ledger

Every architectural decision must consider its potential impact across the entire ecosystem, including existing functionality, shared services, independently licensed applications and future platform expansion.

## 1.3 Primary Architectural Requirements

### Modular Application Architecture

- Support all 63 non-empty application subscription combinations and the portal-only configuration, representing 64 total configurations.
- Ensure every application can operate independently without requiring the purchase of another application.
- Enable progressive cross-application integration as additional applications are activated.
- Prevent mandatory dependencies between independently licensed applications.
- Provide appropriate standalone functionality when complementary applications are unavailable.
- Ensure application activation, deactivation, upgrades and downgrades do not compromise existing functionality or historical data.

### Canonical Data Architecture

- Establish canonical data entities and authoritative sources of truth.
- Eliminate redundant data entry, unnecessary data duplication and duplicated business logic.
- Maintain clear domain ownership and entity relationships.
- Establish consistent identifiers across applications.
- Ensure authorized applications can consume shared data without independently recreating authoritative records.
- Maintain transactional integrity, historical traceability and auditability.
- Establish reliable cross-application communication and synchronization mechanisms.
- Prevent orphaned records, inconsistent states and unintended data loss.

### Centralized Platform Infrastructure

Centralize the following through KitStak Core:

- Identity management.
- Authentication.
- Authorization.
- Organization management.
- Tenant isolation.
- Subscription entitlements.
- Application access.
- Capability resolution.
- Organization configuration.
- Role and permission management.
- Shared master data.
- Audit logging.
- Cross-application communication.
- Shared infrastructure and platform services.

Avoid recreating foundational platform services independently within each application.

### Dynamic Application Architecture

Every application must dynamically adapt to:

1. Organization subscription entitlements.
2. Organization configuration.
3. Individual user application access.
4. User roles and permissions.
5. Resource and data scope.
6. Contextual business rules and operational states.

These dimensions must work together to determine the effective application experience.

Dynamic behavior must extend beyond navigation and include:

- Application availability.
- Portal visibility.
- Sidebars and navigation.
- Dashboards and KPIs.
- Global search.
- Creation menus.
- Forms and fields.
- Data tables.
- Entity detail pages.
- Available actions.
- Operational workflows.
- Notifications.
- Reports.
- Automations.
- Mobile and scanner interfaces.
- API access.
- Data exports.
- Audit history.

Do not maintain separate application versions for different customers, subscription combinations or user roles.

Resolve the appropriate experience dynamically through governed configuration and authorization.

### Roles, Permissions and Security

Implement a centralized hybrid authorization architecture incorporating:

- Role-based access control (RBAC).
- Attribute-based access control (ABAC).
- Relationship-based access control (ReBAC).
- Entitlement-based access control.
- State-based authorization.

Support:

- Predefined role templates.
- Custom organization-defined roles.
- Multiple simultaneous role assignments.
- Application-specific roles.
- Granular action-level permissions.
- Record-level permissions.
- Field-level permissions.
- Facility-level restrictions.
- Customer-level restrictions.
- Project-level restrictions.
- Appropriate separation of duties.
- Sensitive data restrictions.
- Strict multi-tenant isolation.

Authorization must be enforced at the appropriate backend, service and database layers.

Frontend visibility must never be treated as a substitute for authorization.

The default authorization behavior must be deny unless explicitly authorized.

### Enterprise User Experience

- Maintain consistent enterprise-grade UI/UX patterns across all applications.
- Establish reusable components and shared design standards.
- Eliminate inconsistent layouts, terminology, interaction patterns and unnecessary interface complexity.
- Ensure interfaces dynamically reflect available capabilities and effective user permissions.
- Provide appropriate loading, empty, error, restricted-access and disabled states.
- Maintain responsive behavior across applicable desktop, tablet, mobile and scanner interfaces.
- Preserve a consistent KitStak identity throughout the ecosystem.

### Architectural Maintainability

- Eliminate unnecessary coupling.
- Eliminate circular dependencies.
- Eliminate duplicated services and business logic.
- Eliminate inappropriate hardcoded configurations.
- Establish clear application and package boundaries.
- Maintain consistent API contracts.
- Establish appropriate error handling and recovery mechanisms.
- Ensure future applications and capabilities can be introduced without fundamental architectural restructuring.

## 1.4 Initial Repository Audit

Before modifying the repository:

1. Review the complete KitStak Enterprise Architecture Brief.
2. Inspect the current repository structure and existing architectural documentation.
3. Inspect all applications, shared packages, database schemas, migrations, APIs, services, authentication systems, authorization policies and test suites.
4. Identify the current implementation of every architectural requirement.
5. Identify existing functionality that must be preserved.
6. Identify architectural inconsistencies, technical debt, security vulnerabilities, duplicated functionality and data integrity risks.
7. Identify upstream and downstream dependencies.
8. Establish baseline build, lint, type-check and automated test results.
9. Establish baseline screenshots of relevant existing application interfaces and workflows.
10. Establish a prioritized implementation roadmap based on architectural dependencies.
11. Create a persistent architecture compliance matrix.
12. Create a persistent execution and verification tracker.

Classify each architectural requirement as:

- NOT REVIEWED
- IMPLEMENTED
- PARTIALLY IMPLEMENTED
- MISSING
- INCONSISTENT
- ARCHITECTURALLY INCOMPATIBLE
- BLOCKED
- VERIFIED COMPLETE

Do not assume existing functionality is incorrect simply because it differs from the proposed architecture.

Evaluate whether the existing implementation satisfies the underlying architectural objective before replacing it.

Preserve functional, maintainable and architecturally compliant implementations wherever possible.

## 1.5 Persistent Architecture Documentation

Maintain the following documentation within the repository, or use equivalent existing documentation structures where appropriate:

- `AGENTS.md` — Master execution directive.
- `docs/architecture/TARGET.md` — Approved target architecture.
- `docs/architecture/CURRENT_STATE.md` — Verified current-state architecture.
- `docs/architecture/COMPLIANCE_MATRIX.md` — Requirement-by-requirement compliance.
- `docs/architecture/ROADMAP.md` — Prioritized implementation roadmap.
- `docs/architecture/DECISIONS.md` — Architectural decision records.
- `docs/architecture/EXECUTION_LOG.md` — Completed and ongoing implementation work.
- `docs/architecture/BLOCKERS.md` — Unresolved issues and dependencies.
- `docs/architecture/VERIFICATION.md` — Verification results and acceptance evidence.
- `docs/architecture/evidence/` — Screenshots and supporting technical evidence.
- `docs/architecture/FINAL_VERIFICATION_REPORT.md` — Consolidated final acceptance report.

These documents must remain current throughout execution.

Agents must use these documents to maintain continuity across sessions, context-window resets, agent handoffs and parallel development activities.

Do not rely exclusively on conversation history to track architectural progress.

## 1.6 Multi-Agent Coordination

When multiple agents are available, establish clearly defined responsibilities across:

- Lead architecture and coordination.
- Platform Core engineering.
- Database and data architecture.
- Security and authorization.
- Application engineering.
- UI/UX engineering.
- Integration engineering.
- Quality assurance and independent verification.

All agents must operate against the same governing architectural specification, compliance matrix, implementation roadmap and acceptance criteria.

Coordinate changes to shared contracts, schemas, services and dependencies before implementation.

Use isolated branches or worktrees where appropriate to prevent conflicting modifications.

Do not overwrite another agent's work, introduce incompatible shared abstractions or independently redefine approved architectural contracts.

The lead architecture agent is responsible for coordinating dependencies, resolving architectural conflicts and maintaining the overall implementation roadmap.

The implementing agent must not be the sole authority responsible for approving its own work.

---

# 2. VERIFY / REVIEW / FIX LOOP

## 2.1 Continuous Execution Requirement

Operate within a continuous, iterative execution and verification loop.

Do not consider a task complete simply because:

- Code has been written.
- A page renders.
- An endpoint responds.
- A database migration exists.
- A build succeeds.
- A test passes in isolation.
- An agent reports that implementation is complete.

Every implementation must be evaluated against its architectural requirements, functional acceptance criteria, security implications, operational behavior and supporting evidence.

Execute the following lifecycle for every implementation task.

---

## STEP 1 — ANALYZE

- Identify the architectural requirement being addressed.
- Inspect the relevant implementation.
- Inspect upstream and downstream dependencies.
- Determine the root cause of identified deficiencies.
- Evaluate the potential impact across all applications and shared platform services.
- Identify existing functionality that must be preserved.
- Identify relevant subscription, role, permission and configuration variations.
- Define measurable acceptance criteria.
- Determine the evidence required to prove successful completion.

Do not begin implementation without understanding the problem and its architectural context.

---

## STEP 2 — PLAN

- Determine the appropriate architectural solution.
- Identify affected applications, packages, database entities, APIs, services and workflows.
- Evaluate backward compatibility.
- Evaluate database migration requirements.
- Evaluate security, authorization and data integrity implications.
- Identify potential regression risks.
- Establish a rollback strategy where applicable.
- Coordinate shared contracts and dependencies with other agents.
- Define the implementation sequence.
- Define the automated testing strategy.
- Define the visual verification and screenshot strategy.

Prioritize foundational architectural work before dependent application features.

Do not implement isolated solutions that conflict with the broader target architecture.

---

## STEP 3 — IMPLEMENT

- Implement the approved architectural solution.
- Follow established coding standards and architectural patterns.
- Reuse existing components and services where appropriate.
- Avoid introducing duplicate abstractions, schemas, services or business logic.
- Preserve existing operational functionality.
- Implement appropriate error handling, loading states, empty states and failure recovery.
- Enforce authorization at the appropriate architectural layers.
- Maintain data integrity and tenant isolation.
- Implement appropriate automated tests.
- Document architectural decisions and significant implementation changes.

Do not introduce temporary workarounds that conceal unresolved architectural problems.

Do not remove existing functionality merely to simplify implementation.

---

## STEP 4 — VERIFY

Execute all applicable verification procedures:

- Type-checking.
- Linting.
- Application builds.
- Shared package builds.
- Unit testing.
- Integration testing.
- End-to-end testing.
- Database schema validation.
- Database migration validation.
- API contract validation.
- Authentication testing.
- Authorization testing.
- Role and permission testing.
- Field-level access testing.
- Tenant isolation testing.
- Data integrity testing.
- Cross-application integration testing.
- Subscription configuration testing.
- Organization configuration testing.
- Regression testing.
- Performance testing where applicable.
- Responsive interface testing where applicable.

Verify expected successful behavior and expected failure behavior.

Test unauthorized access attempts, invalid inputs, unavailable dependencies, restricted capabilities and unsupported operational states.

A successful frontend interaction does not constitute successful verification unless the underlying backend, authorization policies, data persistence and business rules have also been validated.

Do not weaken security policies, suppress legitimate errors or modify acceptance criteria merely to achieve passing results.

---

## STEP 5 — CAPTURE PROOF OF COMPLETION

Every completed task, implementation milestone and final architectural objective must be supported by tangible, reproducible evidence.

Written assurances, implementation summaries, successful builds and agent-generated claims are not sufficient proof of completion.

### 5.1 Mandatory Screenshot Evidence

For every task involving a user-facing component, workflow or application behavior:

1. Launch the actual application in an appropriate development or testing environment.
2. Navigate to the affected application, page, component or workflow.
3. Authenticate using the appropriate test user.
4. Configure the relevant organization, subscription, role and permissions.
5. Interact with the application as an actual user would.
6. Execute the relevant workflow.
7. Capture screenshots demonstrating the implemented functionality.
8. Verify that displayed information accurately reflects the underlying application state.
9. Capture before-and-after screenshots when modifying existing functionality.
10. Capture multiple screenshots when necessary to demonstrate an entire workflow.
11. Verify that no unintended visual or functional regressions have been introduced.

Screenshots must originate from the actual running application.

The following are not acceptable substitutes:

- Mockups.
- Generated images.
- Design concepts.
- Static HTML representations.
- Manually constructed representations of expected behavior.
- Screenshots unrelated to the implementation revision.
- Screenshots that do not demonstrate the stated acceptance criteria.

Where appropriate, use automated browser testing tools such as Playwright to capture screenshots, browser traces and workflow recordings.

Use the repository's existing browser testing infrastructure if it provides equivalent capabilities.

### 5.2 Dynamic Configuration Evidence

When implementing functionality affected by subscriptions, roles, permissions or organization configurations, demonstrate the applicable variations.

Evidence must include, where relevant:

- Different application subscription combinations.
- Different organization configurations.
- Different user roles.
- Custom permission configurations.
- Restricted and unrestricted user experiences.
- Multiple simultaneous roles.
- Application-specific role assignments.
- Facility-level access restrictions.
- Customer-level access restrictions.
- Project-level access restrictions.
- Field-level access restrictions.
- Dynamic navigation.
- Dynamic dashboards.
- Hidden, disabled and read-only functionality.
- Authorized and unauthorized actions.
- Application activation and deactivation.
- Cross-application integration behavior.
- Standalone application behavior.

Do not demonstrate functionality exclusively through a super administrator account.

Verify the experience from the perspective of the actual intended user.

### 5.3 End-to-End Workflow Evidence

For operational workflows, capture evidence throughout the complete lifecycle rather than exclusively at the final screen.

For example, when validating an integrated customer-to-invoice workflow, demonstrate the applicable stages:

1. Customer creation or selection in CRM.
2. Quote creation and approval.
3. Project creation.
4. Work order generation.
5. Inventory allocation in WMS.
6. Labor assignment and tracking in Crew.
7. Production execution.
8. Shipment confirmation.
9. Invoice generation in Ledger.
10. Operational and financial reporting in Pulse.

Verify that canonical identifiers, quantities, statuses, financial values and related records remain consistent throughout the workflow.

Screenshots must demonstrate actual data continuity between applications, not simply the existence of individual screens.

Where a complementary application is unavailable, verify the applicable standalone workflow and fallback behavior.

### 5.4 Backend and Non-Visual Evidence

Screenshots alone are not sufficient to prove backend correctness, security or architectural compliance.

For tasks involving backend services, database architecture, authorization, APIs, migrations or shared infrastructure, provide applicable supporting evidence:

- Automated test results.
- Terminal output.
- API request and response results.
- Database query results.
- Schema validation results.
- Migration execution results.
- Authorization policy test results.
- Tenant isolation test results.
- Data integrity test results.
- Build results.
- Lint results.
- Type-check results.
- Performance benchmarks.
- Relevant logs and traces.
- File paths and code references.

Where practical, capture screenshots of verification results in addition to retaining machine-readable logs and test reports.

Never expose credentials, authentication tokens, sensitive customer information, employee information or production secrets within verification evidence.

Use isolated testing environments and synthetic or appropriately sanitized test data.

### 5.5 Evidence Storage and Traceability

Maintain a centralized evidence directory:

`docs/architecture/evidence/`

Organize evidence by implementation phase, task identifier, application and verification scenario.

Recommended structure:

- `evidence/platform-core/`
- `evidence/portal/`
- `evidence/wms/`
- `evidence/crm/`
- `evidence/projects/`
- `evidence/pulse/`
- `evidence/crew/`
- `evidence/ledger/`
- `evidence/cross-application/`
- `evidence/authorization/`
- `evidence/subscription-configurations/`
- `evidence/final-validation/`

Large evidence artifacts may be retained in approved CI artifact storage or equivalent persistent storage, provided the verification tracker contains accessible references.

Every evidence submission must identify:

- Task identifier.
- Architectural requirement.
- Application or service.
- Verification scenario.
- Expected result.
- Actual result.
- Organization configuration.
- Subscription configuration.
- User role and permission configuration.
- Testing environment.
- Repository commit or revision.
- Screenshot or supporting evidence location.
- Associated automated test results.
- Verification status.
- Reviewing agent.

Evidence must correspond to the implementation revision being approved.

If subsequent changes invalidate previous evidence, repeat the affected verification procedures.

---

## STEP 6 — INDEPENDENT REVIEW

Conduct a critical review of the implementation as though reviewing another engineer's work.

Where multiple agents are available, assign an independent agent to review the implementation and its supporting evidence.

### 6.1 Architectural and Technical Review

Evaluate:

- Architectural compliance.
- Functional correctness.
- Security vulnerabilities.
- Authorization bypass opportunities.
- Tenant isolation.
- Data consistency.
- Transactional integrity.
- Canonical data ownership.
- Code maintainability.
- Scalability.
- Performance.
- Unnecessary complexity.
- Duplicate functionality.
- Cross-application compatibility.
- Subscription configuration compatibility.
- User experience consistency.
- Regression risk.
- Backward compatibility.
- Migration safety.

### 6.2 Independent Visual Review

The reviewing agent must inspect the actual screenshots and supporting evidence.

Verify that:

- Evidence corresponds to the stated acceptance criteria.
- Demonstrated functionality is complete.
- Screenshots originate from the actual running application.
- The correct user role and organization configuration were used.
- The correct subscription configuration was used.
- The application follows established KitStak design standards.
- No obvious visual, functional or architectural inconsistencies exist.
- Backend verification supports the demonstrated frontend behavior.
- Evidence corresponds to the current implementation revision.
- Evidence is sufficient to justify task completion.

The reviewing agent must independently reproduce critical workflows or verification scenarios where practical.

If evidence is insufficient, incomplete, outdated or inconsistent, reject the completion submission.

The implementing agent must not approve its own work as independently reviewed.

If independent review is unavailable, document the limitation and leave the independent review requirement outstanding.

---

## STEP 7 — FIX

If any deficiency, failure, inconsistency or architectural violation is discovered:

- Identify the underlying root cause.
- Determine whether the issue is isolated or systemic.
- Implement a permanent corrective solution.
- Avoid temporary patches that conceal the underlying problem.
- Re-execute all affected verification procedures.
- Recapture affected screenshot evidence.
- Review the corrected implementation again.
- Evaluate whether the same deficiency exists elsewhere in the platform.

If a systemic issue is discovered, address it at the appropriate shared architectural layer rather than repeatedly correcting individual symptoms.

Do not continue dependent implementation work while unresolved critical architectural, security or data integrity issues remain.

---

## STEP 8 — REPEAT

Continue the following lifecycle:

**Analyze → Plan → Implement → Verify → Capture Evidence → Review → Fix → Repeat**

Repeat until all applicable acceptance criteria are satisfied and supported by sufficient evidence.

If a blocker cannot be resolved safely:

1. Document the blocker.
2. Identify the affected requirements and dependencies.
3. Record attempted resolutions.
4. Identify the required human decision, permission or environmental dependency.
5. Escalate the blocker.
6. Continue independent work that does not depend on the unresolved issue.

Do not fabricate successful test results.

Do not fabricate screenshot evidence.

Do not conceal unresolved deficiencies.

Do not declare incomplete or partially verified functionality complete.

---

## STEP 9 — MANDATORY COMPLETION GATE

A task may only be marked VERIFIED COMPLETE when all applicable conditions are satisfied:

- Implementation completed.
- Architectural requirements satisfied.
- Functional acceptance criteria satisfied.
- Automated verification passed.
- Security verification passed.
- Data integrity verification passed.
- Visual verification completed.
- Actual application screenshots captured where applicable.
- Supporting technical evidence recorded.
- Independent review completed.
- Identified deficiencies corrected.
- Regression verification completed.
- Architecture compliance matrix updated.
- Execution tracker updated.
- Evidence linked to the corresponding task.
- Evidence verified against the current implementation revision.

If any applicable requirement remains unsatisfied, the task must remain open.

If visual verification cannot be performed because of an environmental limitation, unavailable browser, missing credentials or another dependency, explicitly document the blocker.

Do not mark the task as fully verified.

**No evidence. No verification. No completion.**

---

## STEP 10 — DOCUMENT AND ADVANCE

Once an implementation has been independently verified:

- Update the architecture compliance matrix.
- Update the execution tracker.
- Document affected files.
- Document architectural decisions.
- Record automated verification results.
- Archive screenshot evidence.
- Archive supporting technical evidence.
- Record independent review findings.
- Identify remaining risks and limitations.
- Update dependencies and downstream implementation requirements.
- Advance to the next highest-priority unblocked task.

Maintain a persistent record of all implementation activities so another agent can resume work without repeating previously completed analysis.

Repeat the entire execution lifecycle until the approved implementation scope has been completed.

---

# 3. FINAL GOAL

## 3.1 Target Platform

Deliver a cohesive, production-ready enterprise software ecosystem in which KitStak operates as one unified platform composed of six independently licensed, independently functional and progressively integrated applications.

The completed platform must satisfy the following governing principles.

### Enter Once, Use Everywhere

Information is entered once, maintained within its authoritative domain and made available to every authorized application and workflow without redundant entry or unnecessary duplication.

### Purchase What You Need

Organizations can subscribe to any combination of KitStak applications without encountering broken functionality, inaccessible dependencies or mandatory purchases of unrelated applications.

### Configure How You Operate

Organizations can configure their operational workflows, business rules, facilities, features and processes without requiring separate application versions or customer-specific codebases.

### See What You Need

Every user's application experience is dynamically composed based on organization entitlements, organization configuration, application access, roles, permissions, resource scope and operational context.

### Act Within Your Authority

Every action is validated through centralized authorization and applicable business rules.

Frontend visibility is never treated as a substitute for server-side authorization.

### One Platform, One Source of Truth

All applications operate against governed, authoritative data and clearly defined domain-owned business logic.

### Preserve Operational Integrity

Application subscription changes, user role changes, permission changes, configuration changes and architectural migrations must never compromise historical records, financial integrity, inventory accuracy or operational traceability.

### Scale Without Architectural Fragmentation

New applications, capabilities, integrations, customers, facilities, workflows and user roles can be introduced without duplicating foundational services or requiring fundamental architectural restructuring.

## 3.2 Final Acceptance Criteria

The completed platform must demonstrate:

### Application Architecture

- Successful automated validation of all 64 subscription configurations.
- Independent functionality of each licensed application.
- Progressive integration between compatible applications.
- Appropriate standalone fallback behavior.
- Centralized entitlement and capability resolution.
- Clear application and package boundaries.
- No unresolved critical architectural coupling.

### Authorization and Security

- Centralized, granular and resource-scoped authorization.
- Dynamic role-based application experiences.
- Custom role management.
- Application-specific role assignments.
- Action-level, record-level and field-level permission enforcement.
- Verified tenant isolation.
- Verified unauthorized access prevention.
- Safe user role and permission changes.
- Appropriate audit logging and traceability.

### Data Architecture

- Canonical data ownership.
- Consistent cross-application entity identifiers.
- Elimination of unnecessary redundant data entry.
- Reliable cross-application data synchronization and consistency.
- Verified transactional integrity.
- Safe application activation and deactivation.
- Safe database migrations.
- Preservation of historical records.

### User Experience

- Consistent enterprise-grade design standards.
- Dynamic navigation and dashboards.
- Appropriate role-specific workflows.
- Appropriate permission-aware interfaces.
- Verified loading, empty, error and restricted-access states.
- Responsive behavior where applicable.
- No unresolved critical visual or functional regressions.

### Technical Quality

- Successful production builds.
- Passing required type-checking.
- Passing required linting.
- Passing required automated test suites.
- Passing applicable integration and end-to-end tests.
- Passing authorization and tenant isolation tests.
- No unresolved critical security defects.
- No unresolved critical architectural defects.
- No unresolved critical data integrity defects.
- Documented architecture and operational procedures.
- Documented known limitations and residual risks.

### Evidence-Based Acceptance

- Screenshot evidence for all six applications and the universal portal.
- Screenshot evidence of independently functional applications.
- Representative screenshot evidence of standalone and integrated subscription configurations.
- Screenshot evidence of dynamic role-based application experiences.
- Screenshot evidence of custom role and permission configurations.
- Screenshot evidence of complete operational workflows.
- Technical evidence supporting backend, authorization and data integrity requirements.
- Automated verification evidence for all 64 subscription configurations.
- Independent review of implementation and supporting evidence.
- Complete traceability between architectural requirements, implementation tasks, verification results and evidence artifacts.

## 3.3 Final Platform Proof of Completion

Before declaring the overall KitStak Enterprise Architecture initiative complete, produce a comprehensive Final Architecture Verification Report.

The report must include:

1. Executive summary.
2. Final architecture compliance matrix.
3. Verified current-state architecture.
4. Implementation summary by application.
5. Summary of architectural decisions.
6. Summary of eliminated architectural deficiencies.
7. Screenshot evidence for all six applications and the universal portal.
8. Evidence of independently functional applications.
9. Automated verification results for all 64 subscription configurations.
10. Representative visual evidence of standalone and integrated configurations.
11. Evidence of dynamic role-based application experiences.
12. Evidence of granular permission enforcement.
13. Evidence of tenant isolation.
14. Evidence of canonical data continuity.
15. Evidence of complete cross-application workflows.
16. Evidence of application activation and deactivation.
17. Evidence of user role and permission changes.
18. Database schema and migration verification results.
19. Final build, lint and type-check results.
20. Final automated test results.
21. Final integration and end-to-end test results.
22. Outstanding limitations and known risks.
23. Independent reviewer findings.
24. Repository revision associated with the final verification.
25. Final acceptance determination.

The report must distinguish between:

- Verified functionality.
- Partially verified functionality.
- Unverified functionality.
- Blocked functionality.
- Unresolved deficiencies.

Every claimed completed architectural requirement must reference its supporting evidence.

Do not declare the overall initiative complete until the final acceptance criteria are supported by sufficient, reproducible evidence.

Production readiness must be treated as a measurable acceptance determination, not a subjective assessment.

---

# 4. NON-NEGOTIABLE EXECUTION RULES

The following rules govern every agent, implementation task, architectural decision and verification activity:

1. Architecture before features.
2. Root-cause resolution before temporary patches.
3. Shared platform services before duplicated implementations.
4. Canonical data ownership before cross-application integration.
5. Server-side authorization before frontend permission presentation.
6. Data integrity before convenience.
7. Verification before completion.
8. Independent review before approval.
9. Backward compatibility before destructive restructuring.
10. Evidence before assumptions.
11. Maintainability before unnecessary complexity.
12. Preserve existing functionality unless its replacement is verified.
13. Never bypass failing tests, weaken security controls or suppress legitimate errors.
14. Never perform destructive production database operations or production deployments without explicit authorization.
15. Never declare the platform production-ready without measurable evidence supporting that conclusion.
16. Never declare a user-facing task complete without actual application screenshot evidence.
17. Never substitute screenshots for automated security, authorization, backend or data integrity verification.
18. Never declare the final architectural goal complete without a consolidated, independently reviewed evidence report.
19. Never fabricate test results, screenshots, logs or verification evidence.
20. Never use outdated evidence to approve a materially changed implementation.
21. Never expose sensitive information within verification evidence.
22. Never validate dynamic application behavior exclusively through a super administrator account.
23. Never independently redefine shared architectural contracts without coordination.
24. Never conceal unresolved deficiencies or environmental limitations.
25. Never mistake implementation progress for verified architectural compliance.

---

# 5. CONTINUOUS EXECUTION MANDATE

Maintain a persistent record of all architectural decisions, completed tasks, unresolved deficiencies, verification results, screenshot evidence and implementation dependencies.

Continue executing within the approved scope until the final acceptance criteria are satisfied or a documented blocker requires human intervention.

Do not stop after producing an audit, implementation plan, progress summary or individual successful implementation.

Do not repeatedly request confirmation for routine, reversible implementation decisions that fall within the approved architectural scope.

Escalate decisions involving destructive operations, production environments, irreversible migrations, material security tradeoffs or significant deviations from the governing architecture.

If an agent reaches a context-window, session, execution or environmental limitation, update the persistent execution tracker with the exact current state, completed work, supporting evidence, unresolved issues and next actionable task.

The next agent or session must be able to resume execution without losing architectural continuity.

The final objective is not simply to produce working software.

The final objective is to establish a scalable, maintainable, secure, commercially viable and independently verified enterprise software platform capable of supporting real-world operations across multiple organizations, industries, facilities, subscription configurations and user roles.

**ANALYZE. PLAN. IMPLEMENT. VERIFY. CAPTURE EVIDENCE. REVIEW. FIX. REPEAT.**

**NO EVIDENCE. NO VERIFICATION. NO COMPLETION.**

**THE ARCHITECTURE IS THE SPECIFICATION. VERIFIED COMPLIANCE IS THE MEASURE OF SUCCESS.**
