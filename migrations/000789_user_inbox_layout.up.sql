-- How a person's inbox lays out on a wide screen (contracts/api.md User.inbox_layout):
-- "split" shows the list beside a preview of the focused ticket, "list" shows the list alone.
ALTER TABLE users
    ADD COLUMN inbox_layout text NOT NULL DEFAULT 'split' CHECK (inbox_layout IN ('split', 'list'));
