UPDATE api_keys SET scopes = array_remove(scopes, 'collab:organize') WHERE 'collab:organize' = ANY(scopes);
ALTER TABLE api_keys DROP COLUMN mail_account_ids;
