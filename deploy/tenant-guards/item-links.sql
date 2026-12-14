-- Run once after Core and CRM installation, before stage.sql. No grants.
-- The schema owner must see every row. Fail the entire change on unknown ownership.
DO $links$
DECLARE
 old_security text := current_setting('row_security');
 old_timeout text := current_setting('lock_timeout');
BEGIN
 SET LOCAL lock_timeout='3s';
 SET LOCAL row_security=off;
 LOCK TABLE crm.core_item_links IN ACCESS EXCLUSIVE MODE;
 ALTER TABLE crm.core_item_links ADD COLUMN org_id uuid;
 UPDATE crm.core_item_links l SET org_id=c.org_id
 FROM crm.items c JOIN core.items i ON i.org_id=c.org_id
 WHERE c.id=l.item_id AND i.id=l.core_item_id;
 IF EXISTS (SELECT FROM crm.core_item_links WHERE org_id IS NULL) THEN
   RAISE EXCEPTION 'Unresolved CRM item links. Review both parents before retrying.' USING ERRCODE='23514';
 END IF;
 CREATE UNIQUE INDEX crm_item_org_identity ON crm.items(org_id,id);
 ALTER TABLE crm.core_item_links
   ALTER COLUMN org_id SET NOT NULL,
   ADD CONSTRAINT bridge_core_org_fk FOREIGN KEY(org_id,core_item_id)
     REFERENCES core.items(org_id,id) ON DELETE CASCADE,
   ADD CONSTRAINT bridge_crm_org_fk FOREIGN KEY(org_id,item_id)
     REFERENCES crm.items(org_id,id) ON DELETE CASCADE;
 PERFORM set_config('row_security',old_security,true);
 PERFORM set_config('lock_timeout',old_timeout,true);
END
$links$;
