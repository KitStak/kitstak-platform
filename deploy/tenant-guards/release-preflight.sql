-- Post-install inventory only. Requires the billing worker schema.
-- Execute with an approved read-only login. No secrets, tenant rows or role changes.
-- This cannot certify the deployment, live connection identity or a recovery point.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '10s';
WITH services(service, guard_name) AS (
  VALUES ('kitstak_portal', NULL), ('kitstak_crm', 'crm_app'), ('kitstak_wms', NULL),
         ('kitstak_projects', 'pm_app'), ('kitstak_crew', 'crew_app'),
         ('kitstak_ledger', 'ledger_app'), ('kitstak_pulse', 'pulse_app')
), inventory AS (
  SELECT s.guard_name,
    r.rolcanlogin AND r.rolinherit AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreatedb
      OR r.rolcreaterole OR r.rolreplication) AS restricted,
    EXISTS (SELECT FROM pg_auth_members m JOIN pg_roles g ON g.oid=m.roleid
      WHERE m.member=r.oid AND g.rolname='kitstak_scoped'
        AND m.inherit_option AND NOT m.set_option AND NOT m.admin_option) AS scoped,
    EXISTS (SELECT FROM pg_auth_members m JOIN pg_roles g ON g.oid=m.roleid
      WHERE m.member=r.oid AND g.rolname='kitstak_auth'
        AND m.set_option AND NOT m.inherit_option AND NOT m.admin_option) AS auth_switch,
    EXISTS (SELECT FROM pg_auth_members m JOIN pg_roles g ON g.oid=m.roleid
      WHERE m.member=r.oid AND g.rolname=s.guard_name
        AND m.inherit_option AND m.set_option AND NOT m.admin_option) AS guarded
  FROM services s LEFT JOIN pg_roles r ON r.rolname=s.service
)
SELECT now() AS observed_at, current_setting('transaction_read_only') AS read_only,
  count(*) AS expected_services, count(*) FILTER (WHERE restricted) AS restricted,
  count(*) FILTER (WHERE scoped) AS scoped, count(*) FILTER (WHERE auth_switch) AS auth_switches,
  count(guard_name) AS expected_guards, count(*) FILTER (WHERE guarded) AS guards,
  to_regclass('wms_setup.jobs') IS NOT NULL AS warehouse_queue,
  (SELECT consumer FROM kitstak_billing_worker.progress WHERE singleton) AS billing_consumer,
  (SELECT verified_at FROM kitstak_billing_worker.progress WHERE singleton) AS billing_verified_at,
  (SELECT count(*) FROM kitstak_billing_worker.deferred) AS deferred,
  (SELECT count(*) FROM kitstak_billing_worker.quarantine WHERE acknowledged_at IS NULL) AS pending_quarantine
FROM inventory;
ROLLBACK;
