-- Keep cardinality checks in the same UUID domain as readers. Changing
-- letter case on a source UUID cannot create another kit or billing link.
-- The migration transaction rolls back on any existing conflict.
DROP INDEX core.record_links_one_job_per_program, core.record_links_one_job_per_build,
           core.record_links_one_program_per_job, core.record_links_one_kit_per_variant;
--> statement-breakpoint
CREATE UNIQUE INDEX record_links_one_job_per_program ON core.record_links(org_id,from_uuid)
 WHERE from_type='pm_program' AND relation='bills_to';
--> statement-breakpoint
CREATE UNIQUE INDEX record_links_one_job_per_build ON core.record_links(org_id,from_uuid)
 WHERE from_type='pm_build' AND relation='bills_to';
--> statement-breakpoint
CREATE UNIQUE INDEX record_links_one_program_per_job ON core.record_links(org_id,to_uuid)
 WHERE from_type='pm_program' AND relation='bills_to';
--> statement-breakpoint
CREATE UNIQUE INDEX record_links_one_kit_per_variant ON core.record_links(org_id,from_uuid,to_type)
 WHERE relation='uses_kit';
--> statement-breakpoint
-- Pulse 0024 can run before or after Core on different installations.
-- Leave its native index intact for the authoritative work order projection.
CREATE UNIQUE INDEX record_links_job_execution_uuid ON core.record_links(org_id,to_uuid)
 WHERE from_type='pulse_job' AND to_type='wms_work_order' AND relation='related';
