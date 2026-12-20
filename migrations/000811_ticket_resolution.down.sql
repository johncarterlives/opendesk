DROP TRIGGER tickets_resolution ON tickets;
DROP FUNCTION ticket_resolution();
ALTER TABLE tickets DROP COLUMN first_solved_at;
