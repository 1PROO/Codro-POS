CREATE TABLE "categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid NOT NULL,
	"name_ar" text NOT NULL,
	"name_en" text,
	"slug" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "categories_store_id_id_unique" UNIQUE("store_id","id")
);
--> statement-breakpoint
CREATE TABLE "pos_terminals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid NOT NULL,
	"name" text NOT NULL,
	"device_code" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pos_terminals_store_id_id_unique" UNIQUE("store_id","id")
);
--> statement-breakpoint
CREATE TABLE "product_barcodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"barcode" text NOT NULL,
	"pack_quantity" numeric DEFAULT '1.000' NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_barcodes_pack_quantity_check" CHECK ("product_barcodes"."pack_quantity" > 0 AND "product_barcodes"."pack_quantity" = round("product_barcodes"."pack_quantity", 3) AND abs("product_barcodes"."pack_quantity") < 1000000000)
);
--> statement-breakpoint
CREATE TABLE "products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid NOT NULL,
	"category_id" uuid,
	"sku" text NOT NULL,
	"name_ar" text NOT NULL,
	"name_en" text,
	"description" text,
	"images" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"slug" text NOT NULL,
	"is_published" boolean DEFAULT false NOT NULL,
	"sold_by" text DEFAULT 'unit' NOT NULL,
	"unit_type" text DEFAULT 'piece' NOT NULL,
	"cost_price_piastres" bigint NOT NULL,
	"selling_price_piastres" bigint NOT NULL,
	"track_inventory" boolean DEFAULT true NOT NULL,
	"low_stock_threshold" numeric,
	"vat_rate_bps" integer DEFAULT 0 NOT NULL,
	"item_code" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "products_store_id_id_unique" UNIQUE("store_id","id"),
	CONSTRAINT "products_sold_by_check" CHECK ("products"."sold_by" IN ('unit', 'weight')),
	CONSTRAINT "products_unit_type_check" CHECK ("products"."unit_type" IN ('piece', 'kg', 'g')),
	CONSTRAINT "products_cost_price_piastres_check" CHECK ("products"."cost_price_piastres" >= 0),
	CONSTRAINT "products_selling_price_piastres_check" CHECK ("products"."selling_price_piastres" >= 0),
	CONSTRAINT "products_low_stock_threshold_check" CHECK ("products"."low_stock_threshold" IS NULL OR ("products"."low_stock_threshold" >= 0 AND "products"."low_stock_threshold" = round("products"."low_stock_threshold", 3) AND abs("products"."low_stock_threshold") < 1000000000)),
	CONSTRAINT "products_vat_rate_bps_check" CHECK ("products"."vat_rate_bps" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sale_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid NOT NULL,
	"sale_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"product_name_snapshot_ar" text NOT NULL,
	"barcode_snapshot" text,
	"quantity" numeric NOT NULL,
	"unit_price_piastres" bigint NOT NULL,
	"unit_cost_piastres" bigint NOT NULL,
	"discount_piastres" bigint DEFAULT 0 NOT NULL,
	"vat_rate_bps" integer DEFAULT 0 NOT NULL,
	"vat_amount_piastres" bigint DEFAULT 0 NOT NULL,
	"line_total_piastres" bigint NOT NULL,
	"line_cost_piastres" bigint NOT NULL,
	"line_profit_piastres" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sale_items_store_id_id_unique" UNIQUE("store_id","id"),
	CONSTRAINT "sale_items_quantity_check" CHECK ("sale_items"."quantity" > 0 AND "sale_items"."quantity" = round("sale_items"."quantity", 3) AND abs("sale_items"."quantity") < 1000000000),
	CONSTRAINT "sale_items_unit_price_piastres_check" CHECK ("sale_items"."unit_price_piastres" >= 0),
	CONSTRAINT "sale_items_unit_cost_piastres_check" CHECK ("sale_items"."unit_cost_piastres" >= 0),
	CONSTRAINT "sale_items_discount_piastres_check" CHECK ("sale_items"."discount_piastres" >= 0),
	CONSTRAINT "sale_items_vat_rate_bps_check" CHECK ("sale_items"."vat_rate_bps" >= 0),
	CONSTRAINT "sale_items_vat_amount_piastres_check" CHECK ("sale_items"."vat_amount_piastres" >= 0),
	CONSTRAINT "sale_items_line_total_piastres_check" CHECK ("sale_items"."line_total_piastres" >= 0),
	CONSTRAINT "sale_items_line_cost_piastres_check" CHECK ("sale_items"."line_cost_piastres" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sale_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid NOT NULL,
	"sale_id" uuid NOT NULL,
	"method" text NOT NULL,
	"amount_piastres" bigint NOT NULL,
	"reference" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sale_payments_method_check" CHECK ("sale_payments"."method" IN ('cash', 'card', 'credit')),
	CONSTRAINT "sale_payments_amount_piastres_check" CHECK ("sale_payments"."amount_piastres" > 0)
);
--> statement-breakpoint
CREATE TABLE "sales" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"terminal_id" uuid,
	"cashier_id" uuid NOT NULL,
	"invoice_number" bigint NOT NULL,
	"idempotency_key" text NOT NULL,
	"status" text NOT NULL,
	"payment_method" text NOT NULL,
	"subtotal_piastres" bigint NOT NULL,
	"discount_piastres" bigint DEFAULT 0 NOT NULL,
	"vat_total_piastres" bigint DEFAULT 0 NOT NULL,
	"total_piastres" bigint NOT NULL,
	"paid_piastres" bigint NOT NULL,
	"change_piastres" bigint DEFAULT 0 NOT NULL,
	"total_cost_piastres" bigint NOT NULL,
	"gross_profit_piastres" bigint NOT NULL,
	"voided_by" uuid,
	"voided_at" timestamp with time zone,
	"void_reason" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_store_id_id_unique" UNIQUE("store_id","id"),
	CONSTRAINT "sales_invoice_number_check" CHECK ("sales"."invoice_number" > 0),
	CONSTRAINT "sales_status_check" CHECK ("sales"."status" IN ('completed','voided','partially_refunded','refunded')),
	CONSTRAINT "sales_payment_method_check" CHECK ("sales"."payment_method" IN ('cash','card','mixed','credit')),
	CONSTRAINT "sales_subtotal_piastres_check" CHECK ("sales"."subtotal_piastres" >= 0),
	CONSTRAINT "sales_discount_piastres_check" CHECK ("sales"."discount_piastres" >= 0),
	CONSTRAINT "sales_vat_total_piastres_check" CHECK ("sales"."vat_total_piastres" >= 0),
	CONSTRAINT "sales_total_piastres_check" CHECK ("sales"."total_piastres" >= 0),
	CONSTRAINT "sales_paid_piastres_check" CHECK ("sales"."paid_piastres" >= 0),
	CONSTRAINT "sales_change_piastres_check" CHECK ("sales"."change_piastres" >= 0),
	CONSTRAINT "sales_total_cost_piastres_check" CHECK ("sales"."total_cost_piastres" >= 0)
);
--> statement-breakpoint
CREATE TABLE "scale_barcode_configs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid NOT NULL,
	"name" text NOT NULL,
	"prefix" text NOT NULL,
	"barcode_length" integer DEFAULT 13 NOT NULL,
	"product_code_length" integer NOT NULL,
	"value_type" text NOT NULL,
	"value_length" integer NOT NULL,
	"value_decimals" integer NOT NULL,
	"has_check_digit" boolean DEFAULT true NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scale_barcode_configs_barcode_length_check" CHECK ("scale_barcode_configs"."barcode_length" >= 8),
	CONSTRAINT "scale_barcode_configs_product_code_length_check" CHECK ("scale_barcode_configs"."product_code_length" > 0),
	CONSTRAINT "scale_barcode_configs_value_type_check" CHECK ("scale_barcode_configs"."value_type" IN ('weight', 'price')),
	CONSTRAINT "scale_barcode_configs_value_length_check" CHECK ("scale_barcode_configs"."value_length" > 0),
	CONSTRAINT "scale_barcode_configs_value_decimals_check" CHECK ("scale_barcode_configs"."value_decimals" >= 0 AND "scale_barcode_configs"."value_decimals" <= 4)
);
--> statement-breakpoint
CREATE TABLE "shifts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid NOT NULL,
	"terminal_id" uuid,
	"cashier_id" uuid NOT NULL,
	"status" text NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"opening_cash_piastres" bigint NOT NULL,
	"expected_cash_piastres" bigint,
	"counted_cash_piastres" bigint,
	"cash_difference_piastres" bigint,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shifts_store_id_id_unique" UNIQUE("store_id","id"),
	CONSTRAINT "shifts_status_check" CHECK ("shifts"."status" IN ('open', 'closed')),
	CONSTRAINT "shifts_opening_cash_piastres_check" CHECK ("shifts"."opening_cash_piastres" >= 0),
	CONSTRAINT "shifts_counted_cash_piastres_check" CHECK ("shifts"."counted_cash_piastres" IS NULL OR "shifts"."counted_cash_piastres" >= 0)
);
--> statement-breakpoint
CREATE TABLE "stock_levels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"quantity" numeric DEFAULT '0.000' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_levels_store_product_unique" UNIQUE("store_id","product_id"),
	CONSTRAINT "stock_levels_quantity_check" CHECK ("stock_levels"."quantity" = round("stock_levels"."quantity", 3) AND abs("stock_levels"."quantity") < 1000000000)
);
--> statement-breakpoint
CREATE TABLE "stock_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"movement_type" text NOT NULL,
	"quantity_delta" numeric NOT NULL,
	"quantity_before" numeric NOT NULL,
	"quantity_after" numeric NOT NULL,
	"unit_cost_piastres" bigint,
	"reference_type" text NOT NULL,
	"reference_id" uuid NOT NULL,
	"reason" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_movements_movement_type_check" CHECK ("stock_movements"."movement_type" IN ('sale','purchase','return','adjustment','void','stocktake')),
	CONSTRAINT "stock_movements_quantity_delta_check" CHECK ("stock_movements"."quantity_delta" = round("stock_movements"."quantity_delta", 3) AND abs("stock_movements"."quantity_delta") < 1000000000),
	CONSTRAINT "stock_movements_quantity_before_check" CHECK ("stock_movements"."quantity_before" = round("stock_movements"."quantity_before", 3) AND abs("stock_movements"."quantity_before") < 1000000000),
	CONSTRAINT "stock_movements_quantity_after_check" CHECK ("stock_movements"."quantity_after" = round("stock_movements"."quantity_after", 3) AND abs("stock_movements"."quantity_after") < 1000000000),
	CONSTRAINT "stock_movements_unit_cost_piastres_check" CHECK ("stock_movements"."unit_cost_piastres" IS NULL OR "stock_movements"."unit_cost_piastres" >= 0)
);
--> statement-breakpoint
CREATE TABLE "store_features" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid NOT NULL,
	"feature_key" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"enabled_at" timestamp with time zone,
	"enabled_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_features_store_feature_key_unique" UNIQUE("store_id","feature_key"),
	CONSTRAINT "store_features_feature_key_check" CHECK ("store_features"."feature_key" IN ('weighted_items','credit_sales','returns','suppliers_purchases','stocktake','price_checker','public_catalog','eta_receipt'))
);
--> statement-breakpoint
CREATE TABLE "store_sequences" (
	"store_id" uuid NOT NULL,
	"sequence_type" text NOT NULL,
	"last_value" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_sequences_store_id_sequence_type_pk" PRIMARY KEY("store_id","sequence_type"),
	CONSTRAINT "store_sequences_sequence_type_check" CHECK ("store_sequences"."sequence_type" IN ('invoice', 'return_invoice')),
	CONSTRAINT "store_sequences_last_value_check" CHECK ("store_sequences"."last_value" >= 0)
);
--> statement-breakpoint
CREATE TABLE "store_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"store_id" uuid NOT NULL,
	"allow_negative_stock" boolean DEFAULT false NOT NULL,
	"default_low_stock_threshold" numeric DEFAULT '5.000' NOT NULL,
	"max_cashier_discount_bps" integer DEFAULT 0 NOT NULL,
	"prices_include_vat" boolean DEFAULT false NOT NULL,
	"tax_registration_number" text,
	"receipt_header_ar" text,
	"receipt_footer_ar" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_settings_store_id_unique" UNIQUE("store_id"),
	CONSTRAINT "store_settings_default_low_stock_threshold_check" CHECK ("store_settings"."default_low_stock_threshold" >= 0 AND "store_settings"."default_low_stock_threshold" = round("store_settings"."default_low_stock_threshold", 3) AND abs("store_settings"."default_low_stock_threshold") < 1000000000),
	CONSTRAINT "store_settings_max_cashier_discount_bps_check" CHECK ("store_settings"."max_cashier_discount_bps" >= 0 AND "store_settings"."max_cashier_discount_bps" <= 10000)
);
--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_actor_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_approver_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "sessions" DROP CONSTRAINT "sessions_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_store_id_id_unique" UNIQUE("store_id","id");
--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pos_terminals" ADD CONSTRAINT "pos_terminals_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_barcodes" ADD CONSTRAINT "product_barcodes_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_barcodes" ADD CONSTRAINT "product_barcodes_store_product_fk" FOREIGN KEY ("store_id","product_id") REFERENCES "public"."products"("store_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_store_category_fk" FOREIGN KEY ("store_id","category_id") REFERENCES "public"."categories"("store_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_store_sale_fk" FOREIGN KEY ("store_id","sale_id") REFERENCES "public"."sales"("store_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_store_product_fk" FOREIGN KEY ("store_id","product_id") REFERENCES "public"."products"("store_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_payments" ADD CONSTRAINT "sale_payments_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_payments" ADD CONSTRAINT "sale_payments_store_sale_fk" FOREIGN KEY ("store_id","sale_id") REFERENCES "public"."sales"("store_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_store_shift_fk" FOREIGN KEY ("store_id","shift_id") REFERENCES "public"."shifts"("store_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_store_terminal_fk" FOREIGN KEY ("store_id","terminal_id") REFERENCES "public"."pos_terminals"("store_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_store_cashier_fk" FOREIGN KEY ("store_id","cashier_id") REFERENCES "public"."users"("store_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_store_voided_by_fk" FOREIGN KEY ("store_id","voided_by") REFERENCES "public"."users"("store_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scale_barcode_configs" ADD CONSTRAINT "scale_barcode_configs_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_store_terminal_fk" FOREIGN KEY ("store_id","terminal_id") REFERENCES "public"."pos_terminals"("store_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_store_cashier_fk" FOREIGN KEY ("store_id","cashier_id") REFERENCES "public"."users"("store_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_levels" ADD CONSTRAINT "stock_levels_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_levels" ADD CONSTRAINT "stock_levels_store_product_fk" FOREIGN KEY ("store_id","product_id") REFERENCES "public"."products"("store_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_store_product_fk" FOREIGN KEY ("store_id","product_id") REFERENCES "public"."products"("store_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_store_created_by_fk" FOREIGN KEY ("store_id","created_by") REFERENCES "public"."users"("store_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_features" ADD CONSTRAINT "store_features_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_features" ADD CONSTRAINT "store_features_store_enabled_by_fk" FOREIGN KEY ("store_id","enabled_by") REFERENCES "public"."users"("store_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_sequences" ADD CONSTRAINT "store_sequences_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_settings" ADD CONSTRAINT "store_settings_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "categories_store_slug_active_idx" ON "categories" USING btree ("store_id","slug") WHERE "categories"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "pos_terminals_store_device_code_active_idx" ON "pos_terminals" USING btree ("store_id","device_code") WHERE "pos_terminals"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "product_barcodes_store_barcode_active_idx" ON "product_barcodes" USING btree ("store_id","barcode") WHERE "product_barcodes"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "product_barcodes_store_product_idx" ON "product_barcodes" USING btree ("store_id","product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "products_store_sku_active_idx" ON "products" USING btree ("store_id","sku") WHERE "products"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "products_store_slug_active_idx" ON "products" USING btree ("store_id","slug") WHERE "products"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "products_store_published_active_idx" ON "products" USING btree ("store_id","is_published") WHERE "products"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "products_store_category_idx" ON "products" USING btree ("store_id","category_id");--> statement-breakpoint
CREATE INDEX "sale_items_store_sale_idx" ON "sale_items" USING btree ("store_id","sale_id");--> statement-breakpoint
CREATE INDEX "sale_payments_store_sale_idx" ON "sale_payments" USING btree ("store_id","sale_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_store_invoice_number_idx" ON "sales" USING btree ("store_id","invoice_number");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_store_idempotency_key_idx" ON "sales" USING btree ("store_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "sales_store_cashier_created_at_idx" ON "sales" USING btree ("store_id","cashier_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "sales_store_shift_idx" ON "sales" USING btree ("store_id","shift_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scale_barcode_configs_store_prefix_active_idx" ON "scale_barcode_configs" USING btree ("store_id","prefix") WHERE "scale_barcode_configs"."is_active" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "shifts_store_cashier_open_idx" ON "shifts" USING btree ("store_id","cashier_id") WHERE "shifts"."status" = 'open';--> statement-breakpoint
CREATE INDEX "shifts_store_opened_at_idx" ON "shifts" USING btree ("store_id","opened_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "stock_movements_store_product_created_at_idx" ON "stock_movements" USING btree ("store_id","product_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "stock_movements_store_reference_idx" ON "stock_movements" USING btree ("store_id","reference_type","reference_id");--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_store_actor_fk" FOREIGN KEY ("store_id","actor_id") REFERENCES "public"."users"("store_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_store_approver_fk" FOREIGN KEY ("store_id","approver_id") REFERENCES "public"."users"("store_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_store_user_fk" FOREIGN KEY ("store_id","user_id") REFERENCES "public"."users"("store_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION prevent_append_only_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Table % is append-only; % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = '55000';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_logs_append_only_trg
BEFORE UPDATE OR DELETE ON "audit_logs"
FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();
--> statement-breakpoint
CREATE TRIGGER stock_movements_append_only_trg
BEFORE UPDATE OR DELETE ON "stock_movements"
FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();
--> statement-breakpoint
CREATE TRIGGER sale_items_append_only_trg
BEFORE UPDATE OR DELETE ON "sale_items"
FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();
--> statement-breakpoint
CREATE TRIGGER sale_payments_append_only_trg
BEFORE UPDATE OR DELETE ON "sale_payments"
FOR EACH ROW EXECUTE FUNCTION prevent_append_only_mutation();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION enforce_sales_immutability()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Table sales is soft-delete only; DELETE is not allowed'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.store_id IS DISTINCT FROM OLD.store_id
    OR NEW.shift_id IS DISTINCT FROM OLD.shift_id
    OR NEW.terminal_id IS DISTINCT FROM OLD.terminal_id
    OR NEW.cashier_id IS DISTINCT FROM OLD.cashier_id
    OR NEW.invoice_number IS DISTINCT FROM OLD.invoice_number
    OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
    OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
    OR NEW.subtotal_piastres IS DISTINCT FROM OLD.subtotal_piastres
    OR NEW.discount_piastres IS DISTINCT FROM OLD.discount_piastres
    OR NEW.vat_total_piastres IS DISTINCT FROM OLD.vat_total_piastres
    OR NEW.total_piastres IS DISTINCT FROM OLD.total_piastres
    OR NEW.paid_piastres IS DISTINCT FROM OLD.paid_piastres
    OR NEW.change_piastres IS DISTINCT FROM OLD.change_piastres
    OR NEW.total_cost_piastres IS DISTINCT FROM OLD.total_cost_piastres
    OR NEW.gross_profit_piastres IS DISTINCT FROM OLD.gross_profit_piastres
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'sales immutable columns cannot be updated; only status, voided_by, voided_at, void_reason, and deleted_at may change'
      USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER sales_immutability_trg
BEFORE UPDATE OR DELETE ON "sales"
FOR EACH ROW EXECUTE FUNCTION enforce_sales_immutability();