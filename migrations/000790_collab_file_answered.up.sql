ALTER TABLE collab_accounts
    ADD COLUMN file_answered_folder_id uuid REFERENCES collab_folders(id) ON DELETE SET NULL,
    ADD COLUMN file_answered_since timestamptz;
