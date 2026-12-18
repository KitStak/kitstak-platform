-- Capture the organization Better Auth actually persisted, for every provider and app.
-- active_organization_id is text. Ignore unbound or stale sessions and refreshes.
CREATE FUNCTION core.audit_session() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.active_organization_id IS NULL OR
     (TG_OP='UPDATE' AND NEW.active_organization_id IS NOT DISTINCT FROM OLD.active_organization_id)
    THEN RETURN NULL; END IF;
  INSERT INTO core.audit_events(org_id,actor_id,source,action,entity_type,entity_id)
    SELECT m.organization_id,NEW.user_id,'core',
      CASE WHEN TG_OP='INSERT' THEN 'auth.sign_in' ELSE 'auth.organization_switched' END,
      'user',NEW.user_id
    FROM core.member m
    WHERE m.user_id=NEW.user_id AND m.organization_id::text=lower(NEW.active_organization_id)
      AND m.role !~* '(^|,)[[:space:]]*deactivated:'
    LIMIT 1;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.audit_session() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER audit_session AFTER INSERT OR UPDATE OF active_organization_id ON core.session
  FOR EACH ROW EXECUTE FUNCTION core.audit_session();
--> statement-breakpoint
-- No authenticated actor or selected organization exists on a rejected login.
-- Only a known user with exactly one active organization can be attributed safely.
CREATE FUNCTION core.audit_sign_in_failure(subject uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  INSERT INTO core.audit_events(org_id,actor_id,source,action,entity_type,entity_id)
    SELECT min(m.organization_id::text)::uuid,NULL,'core','auth.sign_in_failed','user',subject
    FROM core.member m WHERE m.user_id=subject AND m.role !~* '(^|,)[[:space:]]*deactivated:'
    HAVING count(*)=1
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.audit_sign_in_failure(uuid) FROM PUBLIC;
--> statement-breakpoint
-- Preserve the actual manager when provided. Automatic membership cleanup has
-- no human revoker. Do not copy token hashes, prefixes, labels or raw targets.
CREATE FUNCTION core.audit_token_lifecycle() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  -- Both login pools already update last_used_at atomically at most once per minute.
  IF TG_OP='UPDATE' AND NEW.revoked_at IS NULL AND NEW.last_used_at IS DISTINCT FROM OLD.last_used_at THEN
    INSERT INTO core.audit_events(org_id,actor_id,source,action,entity_type,entity_id)
      VALUES(NEW.org_id,NEW.user_id,'core','api_token.authenticated','api_token',NEW.id);
    RETURN NULL;
  END IF;
  IF TG_OP='UPDATE' AND (OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL)
    THEN RETURN NULL; END IF;
  INSERT INTO core.audit_events(org_id,actor_id,source,action,entity_type,entity_id)
    VALUES(NEW.org_id,CASE WHEN TG_OP='INSERT' THEN NEW.user_id ELSE NEW.revoked_by END,'core',
      CASE WHEN TG_OP='INSERT' THEN 'api_token.created' ELSE 'api_token.revoked' END,
      'api_token',NEW.id);
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.audit_token_lifecycle() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER audit_token_lifecycle AFTER INSERT OR UPDATE OF revoked_at,last_used_at ON core.api_tokens
  FOR EACH ROW EXECUTE FUNCTION core.audit_token_lifecycle();
--> statement-breakpoint
CREATE FUNCTION core.audit_token_outcome() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  INSERT INTO core.audit_events(org_id,actor_id,source,action,entity_type,entity_id)
    SELECT t.org_id,t.user_id,'core',
      CASE WHEN NEW.ok THEN 'api_token.used'
           WHEN NEW.error_code='FORBIDDEN' THEN 'api_token.denied'
           ELSE 'api_token.failed' END,
      'api_token',t.id
    FROM core.api_tokens t WHERE t.id=NEW.token_id AND t.org_id=NEW.org_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invalid token organization' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.audit_token_outcome() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER audit_token_outcome AFTER INSERT ON core.api_token_events
  FOR EACH ROW EXECUTE FUNCTION core.audit_token_outcome();
--> statement-breakpoint
-- Refusals are best effort. Keep the first six per token per rolling minute
-- in each of two buckets so invalid input cannot crowd out permission denials.
-- Serialize all services on the same token. The next query obtains a fresh
-- READ COMMITTED snapshot after waiting. Committed writes never take this path.
CREATE FUNCTION core.bound_token_attempts() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  PERFORM FROM core.api_tokens t WHERE t.id=NEW.token_id AND t.org_id=NEW.org_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invalid token organization' USING ERRCODE='23514'; END IF;
  NEW.at := clock_timestamp();
  IF NEW.ok THEN
    -- Successful dry runs have their own budget: a full action catalog can
    -- be rehearsed, but a loop on one action cannot consume that allowance.
    IF (SELECT count(*) >= 60 OR count(*) FILTER (WHERE e.app=NEW.app AND e.action=NEW.action) >= 12
        FROM core.api_token_events e
        WHERE e.token_id=NEW.token_id AND e.org_id=NEW.org_id AND e.ok AND e.dry_run
          AND e.at>NEW.at-interval '1 minute') THEN RETURN NULL; END IF;
  ELSIF EXISTS (
    SELECT FROM core.api_token_events e
    WHERE e.token_id=NEW.token_id AND e.org_id=NEW.org_id AND NOT e.ok
      AND e.at>NEW.at-interval '1 minute'
      AND (e.error_code IS NOT DISTINCT FROM 'FORBIDDEN') =
          (NEW.error_code IS NOT DISTINCT FROM 'FORBIDDEN')
    OFFSET 5
  ) THEN RETURN NULL; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION core.bound_token_attempts() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER bound_token_attempts BEFORE INSERT ON core.api_token_events
  FOR EACH ROW WHEN (NOT NEW.ok OR NEW.dry_run) EXECUTE FUNCTION core.bound_token_attempts();
