-- 0054 and its 0055 privilege correction are independent of the role cutover. Keep it when rolling back the
-- readers. Use this separate reversal only for a rollback of 0054 itself,
-- with token issuance, billing delegation and membership changes paused until replay. The earlier triggers
-- recognize only leading suspension markers. Retired credentials and
-- removed billing access must never be reinstated by a schema rollback.
BEGIN;
CREATE OR REPLACE TRIGGER api_tokens_revoke_on_member_deactivate
AFTER UPDATE OF role ON core.member FOR EACH ROW
WHEN (lower(btrim(NEW.role)) LIKE 'deactivated:%' AND lower(btrim(OLD.role)) NOT LIKE 'deactivated:%')
EXECUTE FUNCTION core.api_tokens_revoke_for_member();
CREATE OR REPLACE TRIGGER billing_manager_cleanup_on_deactivate
AFTER UPDATE OF role ON core.member FOR EACH ROW
WHEN (lower(btrim(NEW.role)) LIKE 'deactivated:%' AND lower(btrim(OLD.role)) NOT LIKE 'deactivated:%')
EXECUTE FUNCTION core.billing_manager_cleanup();
DROP TRIGGER IF EXISTS require_member_for_token ON core.api_tokens;
DROP TRIGGER IF EXISTS require_member_for_manager ON core.billing_managers;
DROP FUNCTION IF EXISTS core.check_delegate_membership();
DELETE FROM drizzle.__kitstak_db_migrations WHERE tag IN ('0054_membership_revocation','0055_delegate_guard_privileges');
COMMIT;
