-- solved_at describes the current spell in solved/closed. Reports count the
-- ticket once, even while it is open again.
ALTER TABLE tickets ADD COLUMN first_solved_at timestamptz;

-- A ticket created finished may have no status change or solve timestamp.
UPDATE tickets SET solved_at = COALESCE(closed_at, created_at)
WHERE status IN ('solved', 'closed') AND solved_at IS NULL;

-- Only an actual transition into a finished status is a solve. A held reply
-- can leave a timeline entry with the same status on both sides.
WITH history AS (
    SELECT workspace_id, ticket_id, min(created_at) AS first_at
    FROM activities
    WHERE type = 'status_changed' AND data->>'to' IN ('solved', 'closed')
      AND data->>'from' IN ('open', 'pending', 'on_hold')
    GROUP BY workspace_id, ticket_id
)
UPDATE tickets t SET first_solved_at = LEAST(t.solved_at, h.first_at)
FROM history h WHERE t.workspace_id = h.workspace_id AND t.id = h.ticket_id;

UPDATE tickets SET first_solved_at = solved_at
WHERE solved_at IS NOT NULL AND first_solved_at IS NULL;

CREATE INDEX tickets_ws_first_solved_idx ON tickets (workspace_id, first_solved_at)
WHERE first_solved_at IS NOT NULL;

-- Every writer, including imports and delivery failures, keeps the first
-- solve. On reopen, hand the start of the stopped clock to SyncSLAPause
-- before clearing solved_at. It applies the team's hours in this transaction.
CREATE FUNCTION ticket_resolution() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.first_solved_at := COALESCE(NEW.first_solved_at, NEW.solved_at);
    IF TG_OP = 'UPDATE' AND OLD.solved_at IS NOT NULL AND NEW.solved_at IS NULL
       AND OLD.sla_policy_id IS NOT NULL THEN
        NEW.sla_paused_at := OLD.solved_at;
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER tickets_resolution BEFORE INSERT OR UPDATE OF solved_at ON tickets
FOR EACH ROW EXECUTE FUNCTION ticket_resolution();
