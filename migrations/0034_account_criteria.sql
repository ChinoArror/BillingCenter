-- Automatic gifts for new accounts can be limited by how the account was created (email sign-up, invitation code,
-- Google, GitHub, administrator) and by its email (domain or full address). AuthCenter reports both with each new
-- account; the email is kept only until the event has been processed. Additive only: existing rules have no criteria
-- and keep giving to every new account.
ALTER TABLE gift_rules ADD COLUMN criteria_json TEXT;
ALTER TABLE gift_trigger_events ADD COLUMN signup_method TEXT;
ALTER TABLE gift_trigger_events ADD COLUMN email TEXT;
