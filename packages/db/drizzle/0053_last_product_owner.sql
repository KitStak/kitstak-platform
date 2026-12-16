-- Member departures delete assignments in 0022. Suspension retains them in
-- 0050. Check the departing member before either change, including independent
-- owner grants. Role editor writes have their own rules.
CREATE FUNCTION core.keep_active_product_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  product text;
BEGIN
  IF OLD.role !~* '(^|,)[[:space:]]*deactivated:'
     AND (TG_OP='DELETE' OR NEW.role ~* '(^|,)[[:space:]]*deactivated:')
     AND EXISTS (SELECT FROM core.organization WHERE id=OLD.organization_id) THEN
    -- Only protect existing unrestricted owners in activated products. Use
    -- a consistent order when one membership owns several products.
    FOR product IN
      SELECT mr.app FROM core.member_roles mr
      JOIN core.role_cutover c ON c.org_id=mr.org_id AND c.app=mr.app
      WHERE mr.org_id=OLD.organization_id AND mr.user_id=OLD.user_id
        AND mr.app IN ('crm','projects','crew','pulse','ledger')
        AND mr.template=mr.app||'.owner'
        AND (mr.app<>'crew' OR mr.scopes @> '{"site":"all"}'::jsonb)
        AND (mr.app<>'projects' OR mr.scopes @> '{"project":"all"}'::jsonb)
        AND NOT EXISTS (SELECT FROM jsonb_each(mr.scopes) d WHERE d.value <> '"all"'::jsonb)
      ORDER BY mr.app
    LOOP
      -- Serialize competing departures. A concurrent stale repeatable-read
      -- snapshot conflicts on the write. Under read committed the subsequent
      -- SELECT sees the winner. A removed marker means PR-4 was undone.
      UPDATE core.role_cutover SET app=product WHERE org_id=OLD.organization_id AND app=product;
      IF FOUND AND NOT EXISTS (
        SELECT FROM core.member_roles mr
        JOIN core.member m ON m.organization_id=mr.org_id AND m.user_id=mr.user_id
        WHERE mr.org_id=OLD.organization_id AND mr.user_id<>OLD.user_id
          AND mr.app=product AND mr.template=product||'.owner'
          AND m.role !~* '(^|,)[[:space:]]*deactivated:'
          AND (mr.app<>'crew' OR mr.scopes @> '{"site":"all"}'::jsonb)
          AND (mr.app<>'projects' OR mr.scopes @> '{"project":"all"}'::jsonb)
          AND NOT EXISTS (SELECT FROM jsonb_each(mr.scopes) d WHERE d.value <> '"all"'::jsonb)
      ) THEN
        RAISE EXCEPTION 'Keep at least one active owner for %', product
          USING ERRCODE='23514', CONSTRAINT='active_product_owner';
      END IF;
    END LOOP;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.keep_active_product_owner() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER keep_active_product_owner_membership
BEFORE DELETE OR UPDATE OF role ON core.member
FOR EACH ROW EXECUTE FUNCTION core.keep_active_product_owner();
