-- A provider refresh token kept so the provider's grant can be revoked when the identity is
-- unlinked or the account deleted (Sign in with Apple, contracts/api.md "Sign in with Apple").
-- Sealed with d.Box; client_id is the client it was issued to (a Services ID or a bundle id).
ALTER TABLE identities
    ADD COLUMN refresh_token_enc bytea,
    ADD COLUMN token_client_id text NOT NULL DEFAULT '';
