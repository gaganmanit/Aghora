CREATE TABLE "jv_agreements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"village" text NOT NULL,
	"tehsil" text,
	"district" text NOT NULL,
	"khasra_nos" text NOT NULL,
	"area_sqft" numeric(14, 3) NOT NULL,
	"share_model" text NOT NULL,
	"owner_share_bps" integer NOT NULL,
	"deposit_paise" bigint DEFAULT 0 NOT NULL,
	"advance_paise" bigint DEFAULT 0 NOT NULL,
	"agreement_date" date,
	"status" text DEFAULT 'negotiation' NOT NULL,
	"project_id" uuid,
	"notes" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jv_agreements_code_unique" UNIQUE("code"),
	CONSTRAINT "jv_agreements_status_check" CHECK ("jv_agreements"."status" in ('negotiation', 'active', 'closed', 'terminated')),
	CONSTRAINT "jv_agreements_share_model_check" CHECK ("jv_agreements"."share_model" in ('area', 'revenue')),
	CONSTRAINT "jv_agreements_share_check" CHECK ("jv_agreements"."owner_share_bps" >= 0 and "jv_agreements"."owner_share_bps" <= 10000),
	CONSTRAINT "jv_agreements_money_check" CHECK ("jv_agreements"."deposit_paise" >= 0 and "jv_agreements"."advance_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE "jv_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agreement_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"authority_status" text DEFAULT 'not_started' NOT NULL,
	"authority" text,
	"ref_no" text,
	"applied_on" date,
	"granted_on" date,
	"valid_until" date,
	"notes" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"doc_no" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jv_approvals_doc_no_unique" UNIQUE("doc_no"),
	CONSTRAINT "jv_approvals_status_check" CHECK ("jv_approvals"."status" in ('draft', 'submitted', 'verified', 'posted', 'cancelled')),
	CONSTRAINT "jv_approvals_authority_check" CHECK ("jv_approvals"."authority_status" in ('not_started', 'applied', 'granted', 'refused', 'not_required')),
	CONSTRAINT "jv_approvals_signed_check" CHECK ("jv_approvals"."status" <> 'posted' or "jv_approvals"."doc_no" is not null)
);
--> statement-breakpoint
CREATE TABLE "jv_landowners" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agreement_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"name" text NOT NULL,
	"phone" text,
	"pan" text,
	"address" text,
	"share_bps" integer NOT NULL,
	CONSTRAINT "jv_landowners_line_unique" UNIQUE("agreement_id","line_no"),
	CONSTRAINT "jv_landowners_share_check" CHECK ("jv_landowners"."share_bps" >= 0 and "jv_landowners"."share_bps" <= 10000)
);
--> statement-breakpoint
CREATE TABLE "jv_tranche_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tranche_id" uuid NOT NULL,
	"voucher_id" uuid NOT NULL,
	"amount_paise" bigint NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jv_tranche_payments_voucher_id_unique" UNIQUE("voucher_id"),
	CONSTRAINT "jv_tranche_payments_amount_check" CHECK ("jv_tranche_payments"."amount_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "jv_tranches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agreement_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"due_date" date,
	"requires" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jv_tranches_kind_check" CHECK ("jv_tranches"."kind" in ('deposit', 'advance')),
	CONSTRAINT "jv_tranches_amount_check" CHECK ("jv_tranches"."amount_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "booking_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
	"voucher_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "booking_receipts_voucher_id_unique" UNIQUE("voucher_id"),
	CONSTRAINT "booking_receipts_kind_check" CHECK ("booking_receipts"."kind" in ('token', 'payment', 'advance_adjustment'))
);
--> statement-breakpoint
CREATE TABLE "booking_stages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"name" text NOT NULL,
	"bps" integer NOT NULL,
	"amount_paise" bigint NOT NULL,
	"sales_invoice_id" uuid,
	"demanded_at" timestamp with time zone,
	"due_date" date,
	CONSTRAINT "booking_stages_line_unique" UNIQUE("booking_id","line_no"),
	CONSTRAINT "booking_stages_bps_check" CHECK ("booking_stages"."bps" > 0 and "booking_stages"."bps" <= 10000),
	CONSTRAINT "booking_stages_demand_check" CHECK (("booking_stages"."sales_invoice_id" is null) = ("booking_stages"."demanded_at" is null))
);
--> statement-breakpoint
CREATE TABLE "bookings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_no" text NOT NULL,
	"kind" text NOT NULL,
	"project_id" uuid NOT NULL,
	"unit_id" uuid,
	"client_party_id" uuid NOT NULL,
	"lead_id" uuid,
	"quotation_id" uuid,
	"tier" text,
	"channel_partner_id" uuid,
	"stage" text DEFAULT 'pre_booking' NOT NULL,
	"booking_date" date NOT NULL,
	"hold_until" date,
	"agreement_date" date,
	"agreement_value_paise" bigint NOT NULL,
	"gst_bps" integer NOT NULL,
	"token_amount_paise" bigint,
	"registered_on" date,
	"notes" text,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bookings_booking_no_unique" UNIQUE("booking_no"),
	CONSTRAINT "bookings_kind_check" CHECK ("bookings"."kind" in ('turnkey', 'unit')),
	CONSTRAINT "bookings_stage_check" CHECK ("bookings"."stage" in ('pre_booking', 'booked', 'cancelled')),
	CONSTRAINT "bookings_unit_check" CHECK (("bookings"."kind" = 'unit') = ("bookings"."unit_id" is not null)),
	CONSTRAINT "bookings_agreement_check" CHECK ("bookings"."stage" <> 'booked' or "bookings"."agreement_date" is not null),
	CONSTRAINT "bookings_cancel_check" CHECK (("bookings"."stage" = 'cancelled') = ("bookings"."cancelled_at" is not null)),
	CONSTRAINT "bookings_value_check" CHECK ("bookings"."agreement_value_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "channel_partners" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"firm_name" text,
	"phone" text NOT NULL,
	"email" text,
	"pan" text,
	"gstin" text,
	"rera_no" text,
	"address" text,
	"bank" jsonb,
	"commission_bps" integer,
	"active" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"doc_no" text,
	"kyc_verified_at" timestamp with time zone,
	"kyc_verified_by" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_partners_status_check" CHECK ("channel_partners"."status" in ('draft', 'submitted', 'verified', 'posted', 'cancelled')),
	CONSTRAINT "channel_partners_commission_check" CHECK ("channel_partners"."commission_bps" is null or ("channel_partners"."commission_bps" >= 0 and "channel_partners"."commission_bps" <= 10000)),
	CONSTRAINT "channel_partners_kyc_check" CHECK (("channel_partners"."status" = 'posted') = ("channel_partners"."kyc_verified_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "commissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
	"channel_partner_id" uuid NOT NULL,
	"base_paise" bigint NOT NULL,
	"bps" integer NOT NULL,
	"amount_paise" bigint NOT NULL,
	"tds_bps" integer DEFAULT 0 NOT NULL,
	"tds_paise" bigint DEFAULT 0 NOT NULL,
	"net_paise" bigint NOT NULL,
	"status" text DEFAULT 'accrued' NOT NULL,
	"journal_entry_id" uuid,
	"entry_no" text,
	"approved_at" timestamp with time zone,
	"approved_by" uuid,
	"voucher_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commissions_booking_id_unique" UNIQUE("booking_id"),
	CONSTRAINT "commissions_status_check" CHECK ("commissions"."status" in ('accrued', 'eligible', 'approved', 'paid', 'cancelled')),
	CONSTRAINT "commissions_net_check" CHECK ("commissions"."net_paise" = "commissions"."amount_paise" - "commissions"."tds_paise" and "commissions"."tds_paise" >= 0),
	CONSTRAINT "commissions_posted_check" CHECK (("commissions"."status" in ('approved', 'paid')) = ("commissions"."journal_entry_id" is not null) or "commissions"."status" = 'cancelled')
);
--> statement-breakpoint
CREATE TABLE "lead_activities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lead_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"body" text NOT NULL,
	"ref_type" text,
	"ref_id" uuid,
	"by" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lead_follow_ups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lead_id" uuid NOT NULL,
	"due_date" date NOT NULL,
	"purpose" text NOT NULL,
	"assigned_to" uuid,
	"status" text DEFAULT 'open' NOT NULL,
	"outcome" text,
	"done_at" timestamp with time zone,
	"done_by" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lead_follow_ups_status_check" CHECK ("lead_follow_ups"."status" in ('open', 'done', 'cancelled')),
	CONSTRAINT "lead_follow_ups_done_check" CHECK (("lead_follow_ups"."status" = 'open') = ("lead_follow_ups"."done_at" is null))
);
--> statement-breakpoint
CREATE TABLE "leads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lead_no" text NOT NULL,
	"name" text NOT NULL,
	"phone" text NOT NULL,
	"email" text,
	"location" text,
	"source" text NOT NULL,
	"channel_partner_id" uuid,
	"path" text DEFAULT 'turnkey' NOT NULL,
	"plot_area_sqft" numeric(14, 3),
	"plot_dimensions" text,
	"budget_paise" bigint,
	"tier_interest" text,
	"project_id" uuid,
	"assigned_to" uuid,
	"stage" text DEFAULT 'new' NOT NULL,
	"stage_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lost_reason" text,
	"notes" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leads_lead_no_unique" UNIQUE("lead_no"),
	CONSTRAINT "leads_stage_check" CHECK ("leads"."stage" in ('new', 'contacted', 'site_visit', 'quoted', 'negotiation', 'won', 'lost')),
	CONSTRAINT "leads_source_check" CHECK ("leads"."source" in ('walk_in', 'referral', 'website', 'social', 'channel_partner', 'hoarding', 'phone', 'other')),
	CONSTRAINT "leads_path_check" CHECK ("leads"."path" in ('turnkey', 'unit')),
	CONSTRAINT "leads_lost_reason_check" CHECK ("leads"."stage" <> 'lost' or "leads"."lost_reason" is not null),
	CONSTRAINT "leads_partner_check" CHECK ("leads"."source" <> 'channel_partner' or "leads"."channel_partner_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "quotation_extras" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"quotation_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"description" text NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"unit" text NOT NULL,
	"rate_paise" bigint NOT NULL,
	"amount_paise" bigint NOT NULL,
	CONSTRAINT "quotation_extras_line_unique" UNIQUE("quotation_id","line_no")
);
--> statement-breakpoint
CREATE TABLE "quotation_floors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"quotation_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"name" text NOT NULL,
	"area_sqft" numeric(14, 3) NOT NULL,
	CONSTRAINT "quotation_floors_line_unique" UNIQUE("quotation_id","line_no")
);
--> statement-breakpoint
CREATE TABLE "quotation_stages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"quotation_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"name" text NOT NULL,
	"bps" integer NOT NULL,
	CONSTRAINT "quotation_stages_line_unique" UNIQUE("quotation_id","line_no"),
	CONSTRAINT "quotation_stages_bps_check" CHECK ("quotation_stages"."bps" > 0 and "quotation_stages"."bps" <= 10000)
);
--> statement-breakpoint
CREATE TABLE "quotation_tiers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"quotation_id" uuid NOT NULL,
	"tier" text NOT NULL,
	"label" text NOT NULL,
	"tagline" text,
	"list_rate_paise" bigint NOT NULL,
	"rate_paise" bigint NOT NULL,
	"specs" jsonb NOT NULL,
	"construction_paise" bigint NOT NULL,
	"extras_paise" bigint NOT NULL,
	"taxable_paise" bigint NOT NULL,
	"cgst_paise" bigint NOT NULL,
	"sgst_paise" bigint NOT NULL,
	"round_off_paise" bigint NOT NULL,
	"total_paise" bigint NOT NULL,
	CONSTRAINT "quotation_tiers_tier_unique" UNIQUE("quotation_id","tier"),
	CONSTRAINT "quotation_tiers_rate_check" CHECK ("quotation_tiers"."rate_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "quotations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doc_no" text,
	"version" integer DEFAULT 1 NOT NULL,
	"parent_id" uuid,
	"lead_id" uuid NOT NULL,
	"quote_date" date NOT NULL,
	"valid_until" date NOT NULL,
	"plot_area_sqft" numeric(14, 3),
	"plot_dimensions" text,
	"facing" text,
	"site_location" text,
	"built_up_sqft" numeric(14, 3) NOT NULL,
	"gst_bps" integer NOT NULL,
	"discount_bps" integer DEFAULT 0 NOT NULL,
	"terms" text,
	"notes" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"sent_at" timestamp with time zone,
	"sent_by" uuid,
	"outcome" text,
	"accepted_tier" text,
	"outcome_at" timestamp with time zone,
	"outcome_by" uuid,
	"outcome_note" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quotations_doc_version_unique" UNIQUE("doc_no","version"),
	CONSTRAINT "quotations_status_check" CHECK ("quotations"."status" in ('draft', 'submitted', 'verified', 'posted', 'cancelled')),
	CONSTRAINT "quotations_posted_numbered_check" CHECK ("quotations"."status" <> 'posted' or "quotations"."doc_no" is not null),
	CONSTRAINT "quotations_accepted_check" CHECK (("quotations"."outcome" = 'accepted') = ("quotations"."accepted_tier" is not null)),
	CONSTRAINT "quotations_outcome_check" CHECK ("quotations"."outcome" is null or "quotations"."status" in ('posted', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "quote_tiers" (
	"tier" text PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"tagline" text,
	"rate_paise" bigint NOT NULL,
	"specs" jsonb NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quote_tiers_tier_check" CHECK ("quote_tiers"."tier" in ('essential', 'smart', 'premium')),
	CONSTRAINT "quote_tiers_rate_check" CHECK ("quote_tiers"."rate_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "units" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"unit_no" text NOT NULL,
	"unit_type" text NOT NULL,
	"block" text,
	"floor" text,
	"area_sqft" numeric(14, 3) NOT NULL,
	"carpet_area_sqft" numeric(14, 3),
	"rate_paise" bigint NOT NULL,
	"other_charges_paise" bigint DEFAULT 0 NOT NULL,
	"facing" text,
	"notes" text,
	"status" text DEFAULT 'available' NOT NULL,
	"booking_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "units_project_no_unique" UNIQUE("project_id","unit_no"),
	CONSTRAINT "units_status_check" CHECK ("units"."status" in ('available', 'held', 'booked', 'sold')),
	CONSTRAINT "units_booking_check" CHECK (("units"."status" = 'available') = ("units"."booking_id" is null)),
	CONSTRAINT "units_rate_check" CHECK ("units"."rate_paise" > 0 and "units"."other_charges_paise" >= 0)
);
--> statement-breakpoint
ALTER TABLE "jv_agreements" ADD CONSTRAINT "jv_agreements_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jv_agreements" ADD CONSTRAINT "jv_agreements_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jv_approvals" ADD CONSTRAINT "jv_approvals_agreement_id_jv_agreements_id_fk" FOREIGN KEY ("agreement_id") REFERENCES "public"."jv_agreements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jv_approvals" ADD CONSTRAINT "jv_approvals_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jv_landowners" ADD CONSTRAINT "jv_landowners_agreement_id_jv_agreements_id_fk" FOREIGN KEY ("agreement_id") REFERENCES "public"."jv_agreements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jv_tranche_payments" ADD CONSTRAINT "jv_tranche_payments_tranche_id_jv_tranches_id_fk" FOREIGN KEY ("tranche_id") REFERENCES "public"."jv_tranches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jv_tranche_payments" ADD CONSTRAINT "jv_tranche_payments_voucher_id_vouchers_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."vouchers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jv_tranche_payments" ADD CONSTRAINT "jv_tranche_payments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jv_tranches" ADD CONSTRAINT "jv_tranches_agreement_id_jv_agreements_id_fk" FOREIGN KEY ("agreement_id") REFERENCES "public"."jv_agreements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_receipts" ADD CONSTRAINT "booking_receipts_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_receipts" ADD CONSTRAINT "booking_receipts_voucher_id_vouchers_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."vouchers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_receipts" ADD CONSTRAINT "booking_receipts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_stages" ADD CONSTRAINT "booking_stages_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_stages" ADD CONSTRAINT "booking_stages_sales_invoice_id_sales_invoices_id_fk" FOREIGN KEY ("sales_invoice_id") REFERENCES "public"."sales_invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_unit_id_units_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."units"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_client_party_id_parties_id_fk" FOREIGN KEY ("client_party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_quotation_id_quotations_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."quotations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_channel_partner_id_channel_partners_id_fk" FOREIGN KEY ("channel_partner_id") REFERENCES "public"."channel_partners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_partners" ADD CONSTRAINT "channel_partners_kyc_verified_by_users_id_fk" FOREIGN KEY ("kyc_verified_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_partners" ADD CONSTRAINT "channel_partners_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_channel_partner_id_channel_partners_id_fk" FOREIGN KEY ("channel_partner_id") REFERENCES "public"."channel_partners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_voucher_id_vouchers_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."vouchers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_activities" ADD CONSTRAINT "lead_activities_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_activities" ADD CONSTRAINT "lead_activities_by_users_id_fk" FOREIGN KEY ("by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_follow_ups" ADD CONSTRAINT "lead_follow_ups_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_follow_ups" ADD CONSTRAINT "lead_follow_ups_assigned_to_users_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_follow_ups" ADD CONSTRAINT "lead_follow_ups_done_by_users_id_fk" FOREIGN KEY ("done_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_follow_ups" ADD CONSTRAINT "lead_follow_ups_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_channel_partner_id_channel_partners_id_fk" FOREIGN KEY ("channel_partner_id") REFERENCES "public"."channel_partners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_assigned_to_users_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_extras" ADD CONSTRAINT "quotation_extras_quotation_id_quotations_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."quotations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_floors" ADD CONSTRAINT "quotation_floors_quotation_id_quotations_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."quotations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_stages" ADD CONSTRAINT "quotation_stages_quotation_id_quotations_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."quotations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_tiers" ADD CONSTRAINT "quotation_tiers_quotation_id_quotations_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."quotations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_sent_by_users_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_outcome_by_users_id_fk" FOREIGN KEY ("outcome_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_tiers" ADD CONSTRAINT "quote_tiers_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "units" ADD CONSTRAINT "units_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "units" ADD CONSTRAINT "units_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "jv_approvals_agreement_idx" ON "jv_approvals" USING btree ("agreement_id");--> statement-breakpoint
CREATE INDEX "jv_tranche_payments_tranche_idx" ON "jv_tranche_payments" USING btree ("tranche_id");--> statement-breakpoint
CREATE INDEX "jv_tranches_agreement_idx" ON "jv_tranches" USING btree ("agreement_id");--> statement-breakpoint
CREATE INDEX "booking_receipts_booking_idx" ON "booking_receipts" USING btree ("booking_id");--> statement-breakpoint
CREATE INDEX "bookings_project_idx" ON "bookings" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "bookings_client_idx" ON "bookings" USING btree ("client_party_id");--> statement-breakpoint
CREATE INDEX "commissions_partner_idx" ON "commissions" USING btree ("channel_partner_id");--> statement-breakpoint
CREATE INDEX "lead_activities_lead_idx" ON "lead_activities" USING btree ("lead_id","at");--> statement-breakpoint
CREATE INDEX "lead_follow_ups_due_idx" ON "lead_follow_ups" USING btree ("status","due_date");--> statement-breakpoint
CREATE INDEX "lead_follow_ups_lead_idx" ON "lead_follow_ups" USING btree ("lead_id");--> statement-breakpoint
CREATE INDEX "leads_stage_idx" ON "leads" USING btree ("stage");--> statement-breakpoint
CREATE INDEX "leads_phone_idx" ON "leads" USING btree ("phone");--> statement-breakpoint
CREATE INDEX "quotations_lead_idx" ON "quotations" USING btree ("lead_id");--> statement-breakpoint
CREATE INDEX "quotations_status_idx" ON "quotations" USING btree ("status");--> statement-breakpoint
CREATE INDEX "units_project_idx" ON "units" USING btree ("project_id");