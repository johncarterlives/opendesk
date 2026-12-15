-- Addresses a member removed from their own recipient suggestions (contracts/collab.md
-- "Recipient suggestions"): a misspelled address once sent, for example. Lower case.
CREATE TABLE collab_hidden_recipients (
    workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email        text NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, user_id, email)
);
