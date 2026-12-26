-- Paying with Anbarr Pay inside a shop's own page (server/embeddedCheckout.ts).
--
-- The buyer names their account by phone or email on the embedded checkout, gets a 6-digit code,
-- and confirms the payment with their PIN or passkey. Codes and the short-lived payment tokens
-- are kept only as hashes. The server also creates this table by itself on start
-- (server/migrations.ts); this file is the same SQL for running by hand.
--
-- Safe to run more than once.

create table if not exists embedded_checkout_challenges (
  id              text primary key,
  session_id      text not null,
  user_id         text,
  identifier_hash text not null,
  channel         text not null,
  code_hash       text not null,
  code_salt       text not null,
  attempts        integer not null default 0,
  pay_attempts    integer not null default 0,
  token_hash      text,
  created_at      text not null,
  expires_at      text not null,
  verified_at     text,
  used_at         text
);

create index if not exists idx_embed_challenge_session on embedded_checkout_challenges (session_id);
create index if not exists idx_embed_challenge_identifier on embedded_checkout_challenges (identifier_hash, created_at);

alter table embedded_checkout_challenges enable row level security;
