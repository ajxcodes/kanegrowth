-- Issue #23: carry the acting member id on each queued offline mutation so a reconcile can
-- attribute the change to the user who made it, even after an app restart.
ALTER TABLE _outbox ADD COLUMN actorId TEXT;
