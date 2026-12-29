-- The organiser's "Show in the public fundraiser list" switch (anbarrpay.com/fundraisers).
-- Existing fundraisers were already in the app's list, so they stay listed. An unlisted fundraiser
-- keeps its own link at /f/:id; it is only left out of lists and search.
-- The app also adds this on start (server/migrations.ts), so running this by hand is optional.
ALTER TABLE fundraisers ADD COLUMN IF NOT EXISTS listed BOOLEAN NOT NULL DEFAULT TRUE;
