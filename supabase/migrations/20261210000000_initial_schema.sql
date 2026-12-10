-- Full Anbarr Pay schema, generated from src/db/schema.ts with drizzle-kit export.
CREATE TABLE "cards" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"label" text NOT NULL,
	"last4" text NOT NULL,
	"masked_number" text NOT NULL,
	"full_number_enc" text NOT NULL,
	"expiry" text NOT NULL,
	"cvv_enc" text NOT NULL,
	"balance_minor" bigint DEFAULT 0 NOT NULL,
	"monthly_limit_minor" bigint NOT NULL,
	"frozen" boolean DEFAULT false NOT NULL,
	"created_at" text NOT NULL
);

CREATE TABLE "checkout_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"merchant_id" text NOT NULL,
	"merchant_name" text NOT NULL,
	"merchant_handle" text NOT NULL,
	"public_key" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"refunded_amount_minor" bigint DEFAULT 0 NOT NULL,
	"reserved_amount_minor" bigint DEFAULT 0 NOT NULL,
	"title" text NOT NULL,
	"reference" text,
	"customer_email" text,
	"metadata_json" text,
	"return_url" text,
	"cancel_url" text,
	"parent_origin" text,
	"allowed_origins_json" text NOT NULL,
	"status" text NOT NULL,
	"payer_id" text,
	"payer_handle" text,
	"transaction_id" text,
	"proof_signature" text,
	"escrow" boolean DEFAULT false NOT NULL,
	"escrow_status" text,
	"paid_via" text,
	"payer_phone" text,
	"payer_network" text,
	"created_at" text NOT NULL,
	"expires_at" text NOT NULL,
	"paid_at" text,
	"refunded_at" text
);

CREATE TABLE "idempotency_keys" (
	"cache_key" text PRIMARY KEY NOT NULL,
	"request_hash" text DEFAULT '' NOT NULL,
	"state" text DEFAULT 'completed' NOT NULL,
	"status" integer DEFAULT 0 NOT NULL,
	"body_json" text DEFAULT '' NOT NULL,
	"locked_until" bigint DEFAULT 0 NOT NULL,
	"created_at" bigint DEFAULT 0 NOT NULL,
	"expires_at" bigint NOT NULL
);

CREATE TABLE "listings" (
	"id" text PRIMARY KEY NOT NULL,
	"seller_id" text NOT NULL,
	"seller_name" text NOT NULL,
	"seller_handle" text NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"category" text NOT NULL,
	"price_minor" bigint NOT NULL,
	"escrow_enabled" boolean DEFAULT true NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" text NOT NULL
);

CREATE TABLE "merchant_keys" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"label" text NOT NULL,
	"public_key" text NOT NULL,
	"secret_key_hash" text NOT NULL,
	"secret_key_prefix" text NOT NULL,
	"webhook_secret_enc" text NOT NULL,
	"allowed_origins_json" text NOT NULL,
	"webhook_url" text,
	"active" boolean DEFAULT true NOT NULL,
	"last_used_at" text,
	"created_at" text NOT NULL,
	CONSTRAINT "merchant_keys_public_key_unique" UNIQUE("public_key")
);

CREATE TABLE "meters" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"provider" text NOT NULL,
	"account_number" text NOT NULL,
	"label" text NOT NULL,
	"created_at" text NOT NULL
);

CREATE TABLE "orders" (
	"id" text PRIMARY KEY NOT NULL,
	"listing_id" text,
	"title" text NOT NULL,
	"buyer_id" text NOT NULL,
	"buyer_name" text NOT NULL,
	"buyer_handle" text NOT NULL,
	"seller_id" text NOT NULL,
	"seller_name" text NOT NULL,
	"seller_handle" text NOT NULL,
	"quantity" integer NOT NULL,
	"total_amount_minor" bigint NOT NULL,
	"note" text NOT NULL,
	"status" text NOT NULL,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL
);

CREATE TABLE "payment_requests" (
	"code" text PRIMARY KEY NOT NULL,
	"creator_id" text NOT NULL,
	"creator_name" text NOT NULL,
	"creator_handle" text NOT NULL,
	"title" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"status" text NOT NULL,
	"paid_by_handle" text,
	"created_at" text NOT NULL,
	"paid_at" text
);

CREATE TABLE "pin_reset_otps" (
	"user_id" text PRIMARY KEY NOT NULL,
	"otp_hash" text NOT NULL,
	"otp_salt" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"expires_at" bigint NOT NULL
);

CREATE TABLE "pin_reset_tokens" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"expires_at" bigint NOT NULL
);

CREATE TABLE "rail_movements" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"user_id" text,
	"session_id" text,
	"network" text NOT NULL,
	"phone" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"fee_minor" bigint DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"attempt" integer DEFAULT 1 NOT NULL,
	"provider_ref" text,
	"payer_instruction" text,
	"transaction_id" text,
	"failure_reason" text,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL,
	CONSTRAINT "rail_movements_provider_ref_unique" UNIQUE("provider_ref")
);

CREATE TABLE "rail_webhook_events" (
	"provider" text NOT NULL,
	"event_id" text NOT NULL,
	"received_at" text NOT NULL,
	CONSTRAINT "rail_webhook_events_provider_event_id_pk" PRIMARY KEY("provider","event_id")
);

CREATE TABLE "recipients" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"name" text NOT NULL,
	"handle_or_account" text NOT NULL,
	"channel" text NOT NULL,
	"created_at" text NOT NULL
);

CREATE TABLE "sandbox_webhook_inbox" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"event_id" text NOT NULL,
	"event_type" text NOT NULL,
	"signature_header" text NOT NULL,
	"signature_valid" boolean DEFAULT true NOT NULL,
	"payload_json" text NOT NULL,
	"created_at" text NOT NULL
);

CREATE TABLE "sca_authorizations" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"action" text NOT NULL,
	"target" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"method" text NOT NULL,
	"expires_at" bigint NOT NULL
);

CREATE TABLE "security_events" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"event_type" text NOT NULL,
	"method" text NOT NULL,
	"outcome" text NOT NULL,
	"detail" text NOT NULL,
	"created_at" text NOT NULL
);

CREATE TABLE "sessions" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"expires_at" bigint NOT NULL,
	"created_at" bigint NOT NULL
);

CREATE TABLE "transactions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"type" text NOT NULL,
	"status" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"fee_minor" bigint DEFAULT 0 NOT NULL,
	"direction" text NOT NULL,
	"channel" text NOT NULL,
	"counterparty_name" text NOT NULL,
	"counterparty_handle" text,
	"note" text NOT NULL,
	"order_id" text,
	"receipt_token" text,
	"created_at" text NOT NULL,
	"balance_after_minor" bigint NOT NULL
);

CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"uid" text,
	"name" text NOT NULL,
	"handle" text NOT NULL,
	"email" text NOT NULL,
	"phone" text DEFAULT '' NOT NULL,
	"role" text NOT NULL,
	"kyc_tier" text DEFAULT 'standard' NOT NULL,
	"id_reference" text,
	"password_hash" text NOT NULL,
	"password_salt" text NOT NULL,
	"pin_hash" text,
	"pin_salt" text,
	"failed_pin_attempts" integer DEFAULT 0 NOT NULL,
	"total_failed_pin_attempts" integer DEFAULT 0 NOT NULL,
	"pin_locked_until" bigint,
	"pin_lockout_tier" integer DEFAULT 0 NOT NULL,
	"biometric_preview_enabled" boolean DEFAULT false NOT NULL,
	"biometric_credentials_json" text DEFAULT '[]' NOT NULL,
	"balance_minor" bigint DEFAULT 0 NOT NULL,
	"reserved_balance_minor" bigint DEFAULT 0 NOT NULL,
	"created_at" text NOT NULL,
	CONSTRAINT "users_uid_unique" UNIQUE("uid"),
	CONSTRAINT "users_handle_unique" UNIQUE("handle"),
	CONSTRAINT "users_email_unique" UNIQUE("email")
);

CREATE TABLE "webauthn_challenges" (
	"challenge_id" text PRIMARY KEY NOT NULL,
	"challenge" text NOT NULL,
	"user_id" text,
	"rp_id" text NOT NULL,
	"type" text NOT NULL,
	"expires_at" bigint NOT NULL
);

CREATE TABLE "webhook_deliveries" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"endpoint_id" text NOT NULL,
	"endpoint_url" text NOT NULL,
	"event_id" text NOT NULL,
	"event_type" text NOT NULL,
	"session_id" text,
	"status" text NOT NULL,
	"http_status" integer,
	"response_snippet" text,
	"error_message" text,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 4 NOT NULL,
	"latency_ms" integer,
	"payload_json" text NOT NULL,
	"next_retry_at" text,
	"locked_until" bigint,
	"created_at" text NOT NULL,
	"delivered_at" text
);

CREATE TABLE "webhook_endpoints" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"label" text NOT NULL,
	"url" text NOT NULL,
	"mode" text DEFAULT 'https' NOT NULL,
	"secret_enc" text NOT NULL,
	"secret_prefix" text NOT NULL,
	"events_json" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"last_status" integer,
	"last_delivery_at" text,
	"created_at" text NOT NULL
);

ALTER TABLE "cards" ADD CONSTRAINT "cards_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "listings" ADD CONSTRAINT "listings_seller_id_users_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "merchant_keys" ADD CONSTRAINT "merchant_keys_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "meters" ADD CONSTRAINT "meters_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "recipients" ADD CONSTRAINT "recipients_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
CREATE INDEX "idx_chk_merchant" ON "checkout_sessions" USING btree ("merchant_id","created_at");
CREATE INDEX "idx_idem_expires" ON "idempotency_keys" USING btree ("expires_at");
CREATE UNIQUE INDEX "uq_rail_movement_key" ON "rail_movements" USING btree ("kind","user_id","idempotency_key");
CREATE INDEX "idx_rail_movement_status" ON "rail_movements" USING btree ("status","updated_at");
CREATE INDEX "idx_rail_movement_session" ON "rail_movements" USING btree ("session_id");
CREATE INDEX "idx_sec_user" ON "security_events" USING btree ("user_id","created_at");
CREATE INDEX "idx_sess_user" ON "sessions" USING btree ("user_id");
CREATE INDEX "idx_tx_user_created" ON "transactions" USING btree ("user_id","created_at");
CREATE INDEX "idx_wh_dlv_retry" ON "webhook_deliveries" USING btree ("status","next_retry_at");

-- Only the Anbarr Pay server (the table owner) may touch these tables. Supabase also serves the
-- public schema over its REST API, so row-level security with no policies and revoked grants
-- keep the anon and authenticated API roles out.
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon, authenticated', t.tablename);
  END LOOP;
END $$;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
