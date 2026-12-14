-- Core owns the bridge. CRM installs its board items independently.
-- Reapply after CRM installation if Core was installed on its own.
DO $links$
DECLARE
 old_security text := current_setting('row_security');
 old_timeout text := current_setting('lock_timeout');
BEGIN
 SET LOCAL lock_timeout='3s';
 SET LOCAL row_security=off;
 LOCK TABLE crm.core_item_links IN ACCESS EXCLUSIVE MODE;
 ALTER TABLE crm.core_item_links ADD COLUMN IF NOT EXISTS org_id uuid;
 IF to_regclass('crm.items') IS NOT NULL THEN
   UPDATE crm.core_item_links l SET org_id=c.org_id
   FROM crm.items c JOIN core.items i ON i.org_id=c.org_id
   WHERE l.org_id IS NULL AND c.id=l.item_id AND i.id=l.core_item_id;
   CREATE UNIQUE INDEX IF NOT EXISTS crm_item_org_identity ON crm.items(org_id,id);
   ALTER TABLE crm.core_item_links DROP CONSTRAINT IF EXISTS bridge_requires_crm;
 ELSIF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='crm.core_item_links'::regclass AND conname='bridge_requires_crm') THEN
   ALTER TABLE crm.core_item_links ADD CONSTRAINT bridge_requires_crm CHECK (false);
 END IF;
 IF EXISTS (SELECT FROM crm.core_item_links WHERE org_id IS NULL) THEN
   RAISE EXCEPTION 'Unresolved CRM item links. Review both parents before retrying.' USING ERRCODE='23514';
 END IF;
 ALTER TABLE crm.core_item_links ALTER COLUMN org_id SET NOT NULL;
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='crm.core_item_links'::regclass AND conname='bridge_core_org_fk') THEN
   ALTER TABLE crm.core_item_links ADD CONSTRAINT bridge_core_org_fk
     FOREIGN KEY(org_id,core_item_id) REFERENCES core.items(org_id,id) ON DELETE CASCADE;
 END IF;
 IF to_regclass('crm.items') IS NOT NULL AND NOT EXISTS (
    SELECT FROM pg_constraint WHERE conrelid='crm.core_item_links'::regclass AND conname='bridge_crm_org_fk'
 ) THEN
   ALTER TABLE crm.core_item_links ADD CONSTRAINT bridge_crm_org_fk
     FOREIGN KEY(org_id,item_id) REFERENCES crm.items(org_id,id) ON DELETE CASCADE;
 END IF;
 PERFORM set_config('row_security',old_security,true);
 PERFORM set_config('lock_timeout',old_timeout,true);
END
$links$;
