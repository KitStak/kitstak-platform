-- The 30 day limit on parked deliveries closes a row with no person behind it. Its recovery
-- record carries no actor: null means the system closed it.
ALTER TABLE core.event_recoveries ALTER COLUMN actor_id DROP NOT NULL;
