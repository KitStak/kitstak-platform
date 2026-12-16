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
--> statement-breakpoint
-- WMS uses an administrator template rather than an owner. Match the Core
-- grant used by isGlobalWmsAdmin. Missing dimensions never mean "all".
-- For assignment changes the WHEN clause checks membership immediately,
-- before the holder can leave or be suspended in the same transaction.
CREATE FUNCTION core.active_wms_admin_scope(tenant uuid, holder uuid, bounds jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  SELECT bounds @> '{"warehouse":"all","client":"all"}'::jsonb
    AND NOT EXISTS (SELECT FROM jsonb_each(bounds) d WHERE d.value <> '"all"'::jsonb)
    AND EXISTS (
      SELECT FROM core.member m
      WHERE m.organization_id=tenant AND m.user_id=holder
        AND m.role !~* '(^|,)[[:space:]]*deactivated:'
    )
$$;
--> statement-breakpoint
-- The role editor and both triggers use the same replacement rule. A
-- provisioned warehouse also needs the profile required by loadWarehouseAccess.
-- SECURITY INVOKER keeps direct calls within the reader's own privileges.
CREATE FUNCTION core.has_other_wms_admin(tenant uuid, excluding_user uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog SET row_security=off AS $$
DECLARE
  warehouse text;
  candidates text[];
  usable boolean;
BEGIN
  SELECT array_agg(mr.user_id::text) INTO candidates FROM core.member_roles mr
  WHERE mr.org_id=tenant AND mr.app='wms' AND mr.template='wms.admin'
    AND mr.user_id IS DISTINCT FROM excluding_user
    AND core.active_wms_admin_scope(tenant,mr.user_id,mr.scopes);
  IF candidates IS NULL THEN RETURN false; END IF;

  SELECT schema_name INTO warehouse FROM core.wms_tenants WHERE org_id=tenant AND status='active';
  IF NOT FOUND THEN RETURN true; END IF;
  IF warehouse NOT IN ('wms','wms_'||replace(tenant::text,'-',''))
     OR to_regclass(format('%I.user_profiles',warehouse)) IS NULL
     OR to_regclass(format('%I.users',warehouse)) IS NULL THEN RETURN false; END IF;
  EXECUTE format('SELECT EXISTS (
    SELECT FROM %1$I.user_profiles p LEFT JOIN %1$I.users u ON u.id::text=p.user_id::text
    WHERE p.user_id::text=ANY($1) AND u.is_active IS DISTINCT FROM FALSE
  )',warehouse) INTO usable USING candidates;
  RETURN usable;
END $$;
--> statement-breakpoint
CREATE FUNCTION core.keep_active_wms_admin() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  tenant uuid;
  departing uuid;
BEGIN
  IF TG_TABLE_NAME='member' THEN
    IF TG_OP='UPDATE' AND NEW.role !~* '(^|,)[[:space:]]*deactivated:' THEN RETURN NEW; END IF;
    tenant := OLD.organization_id;
    departing := OLD.user_id;
  ELSE
    tenant := OLD.org_id;
  END IF;

  -- Both paths serialize on the same marker. Check the departing member's
  -- grant AFTER waiting: a simultaneous transfer may have made it critical.
  -- A missing marker means no cutover or a PR-4 undo.
  IF EXISTS (SELECT FROM core.organization WHERE id=tenant) THEN
    UPDATE core.role_cutover SET app='wms' WHERE org_id=tenant AND app='wms';
    IF FOUND THEN
      -- A concurrent departure may rely on a reactivated administrator
      -- whose grant was still dormant when this edit started.
      IF TG_NAME='keep_dormant_wms_admin_assignment' THEN
        IF NOT core.active_wms_admin_scope(tenant,OLD.user_id,OLD.scopes) THEN RETURN OLD; END IF;
      END IF;
      IF (departing IS NULL OR EXISTS (
        SELECT FROM core.member_roles mr
        WHERE mr.org_id=tenant AND mr.user_id=departing AND mr.app='wms' AND mr.template='wms.admin'
          AND core.active_wms_admin_scope(tenant,mr.user_id,mr.scopes)
      )) AND NOT core.has_other_wms_admin(tenant,departing) THEN
        RAISE EXCEPTION 'Keep at least one active WMS administrator'
          USING ERRCODE='23514', CONSTRAINT='active_product_owner';
      END IF;
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.keep_active_wms_admin() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER keep_active_wms_admin_membership
BEFORE DELETE OR UPDATE OF role ON core.member
FOR EACH ROW EXECUTE FUNCTION core.keep_active_wms_admin();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER keep_active_wms_admin_assignment
AFTER DELETE OR UPDATE OF org_id,user_id,app,template,scopes ON core.member_roles
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
WHEN (OLD.app='wms' AND OLD.template='wms.admin'
  AND core.active_wms_admin_scope(OLD.org_id,OLD.user_id,OLD.scopes))
EXECUTE FUNCTION core.keep_active_wms_admin();
--> statement-breakpoint
-- Keep initially dormant edits separate: revoking an active grant and then
-- suspending its holder in one transaction must not evade the active check.
CREATE CONSTRAINT TRIGGER keep_dormant_wms_admin_assignment
AFTER DELETE OR UPDATE OF org_id,user_id,app,template,scopes ON core.member_roles
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
WHEN (OLD.app='wms' AND OLD.template='wms.admin'
  AND OLD.scopes @> '{"warehouse":"all","client":"all"}'::jsonb
  AND NOT core.active_wms_admin_scope(OLD.org_id,OLD.user_id,OLD.scopes))
EXECUTE FUNCTION core.keep_active_wms_admin();
