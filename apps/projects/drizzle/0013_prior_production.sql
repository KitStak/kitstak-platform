-- Historical production is progress only. Never post it as build_output.
ALTER TABLE pm.builds ADD COLUMN prior_qty numeric(14,3) NOT NULL DEFAULT 0
  CONSTRAINT builds_prior_qty_check CHECK (prior_qty >= 0 AND prior_qty <= planned_qty);
