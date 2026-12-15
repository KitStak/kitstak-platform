-- Synthetic Preview only. Apply after guarded-preview.sql.
-- Drizzle includes updated_at in both visit upserts and favorite moves.
GRANT UPDATE(updated_at) ON crm.recent_visits, crm.favorites TO ks_crm_personal;
-- Rollback removes only the two added column privileges.
-- REVOKE UPDATE(updated_at) ON crm.recent_visits, crm.favorites FROM ks_crm_personal;
