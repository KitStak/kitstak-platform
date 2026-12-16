-- Native UUID spelling must not affect uniqueness, even for direct writers.
-- Preserve the direction of provenance and the typed kit and billing edges.
-- Existing duplicates stop the migration for reconciliation.
CREATE UNIQUE INDEX record_links_symmetric_unique ON core.record_links (
  org_id, relation,
  least(from_type, to_type), greatest(from_type, to_type),
  (case when from_type < to_type then from_uuid when from_type > to_type then to_uuid else least(from_uuid,to_uuid) end),
  (case when from_type < to_type then to_uuid when from_type > to_type then from_uuid else greatest(from_uuid,to_uuid) end)
) WHERE relation IN ('related','belongs_to');
