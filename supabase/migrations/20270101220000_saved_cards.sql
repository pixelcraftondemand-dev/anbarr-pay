-- Saved cards (server/dlocal.ts): the card company's card ID and the expiry, never the card number. The app also adds these on start (server/migrations.ts), so running this by hand is optional.
ALTER TABLE bank_cards ADD COLUMN IF NOT EXISTS vault TEXT;
ALTER TABLE bank_cards ADD COLUMN IF NOT EXISTS vault_card_id TEXT;
ALTER TABLE bank_cards ADD COLUMN IF NOT EXISTS exp_month INTEGER CHECK (exp_month BETWEEN 1 AND 12);
ALTER TABLE bank_cards ADD COLUMN IF NOT EXISTS exp_year INTEGER;
