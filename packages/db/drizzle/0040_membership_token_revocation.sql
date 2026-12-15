-- Re-enabling a mixed role list must never restore an old API token.
DROP TRIGGER IF EXISTS "api_tokens_revoke_on_member_deactivate" ON "core"."member";
CREATE TRIGGER "api_tokens_revoke_on_member_deactivate"
  AFTER UPDATE OF "role" ON "core"."member"
  FOR EACH ROW
  WHEN (NEW."role" ~* '(^|,)[[:space:]]*deactivated:')
  EXECUTE FUNCTION "core"."api_tokens_revoke_for_member"();
--> statement-breakpoint
DROP TRIGGER IF EXISTS "billing_manager_cleanup_on_deactivate" ON "core"."member";
CREATE TRIGGER "billing_manager_cleanup_on_deactivate"
  AFTER UPDATE OF "role" ON "core"."member"
  FOR EACH ROW
  WHEN (NEW."role" ~* '(^|,)[[:space:]]*deactivated:')
  EXECUTE FUNCTION "core"."billing_manager_cleanup"();
--> statement-breakpoint
DELETE FROM core.billing_managers b
WHERE EXISTS (
  SELECT FROM core.member m WHERE m.organization_id=b.org_id AND m.user_id=b.user_id
    AND m.role ~* '(^|,)[[:space:]]*deactivated:'
);
--> statement-breakpoint

UPDATE core.api_tokens t SET revoked_at = now()
WHERE t.revoked_at IS NULL AND EXISTS (
  SELECT FROM core.member m WHERE m.organization_id=t.org_id AND m.user_id=t.user_id
    AND m.role ~* '(^|,)[[:space:]]*deactivated:'
);
