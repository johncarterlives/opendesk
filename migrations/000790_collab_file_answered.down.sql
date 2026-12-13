ALTER TABLE collab_accounts
    DROP COLUMN IF EXISTS file_answered_since,
    DROP COLUMN IF EXISTS file_answered_folder_id;
