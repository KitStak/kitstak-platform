-- Earlier recovery records predate workflow routing and all targeted Ledger.
ALTER TABLE core.event_recoveries ADD COLUMN IF NOT EXISTS consumer text NOT NULL DEFAULT 'ledger';
