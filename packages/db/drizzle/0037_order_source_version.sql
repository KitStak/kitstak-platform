-- Existing completed links remain valid. Reissue pending requests without a snapshot.
ALTER TABLE core.order_requests ADD COLUMN IF NOT EXISTS source_version text;
