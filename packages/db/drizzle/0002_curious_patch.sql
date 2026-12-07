ALTER TABLE "sales" ADD COLUMN "idempotency_payload_hash" text;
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
    OR NEW.idempotency_payload_hash IS DISTINCT FROM OLD.idempotency_payload_hash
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