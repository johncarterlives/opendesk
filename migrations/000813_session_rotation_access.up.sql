-- The access token a refresh issued, until a request uses it: a replay of the previous
-- refresh token while it is still unused means the answer never reached the client.
ALTER TABLE sessions ADD COLUMN rotation_access_id uuid;
