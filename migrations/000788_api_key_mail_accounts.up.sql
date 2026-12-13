ALTER TABLE api_keys ADD COLUMN mail_account_ids uuid[] NOT NULL DEFAULT '{}';
