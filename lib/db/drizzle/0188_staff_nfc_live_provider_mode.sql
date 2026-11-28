-- Candidate only: do not execute without the separately approved database-delivery procedure.
-- Existing SANDBOX and DEVELOPMENT_MOCK history remains valid and unchanged.
BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE public.staff_nfc_payments
  DROP CONSTRAINT staff_nfc_payments_provider_mode_ck,
  ADD CONSTRAINT staff_nfc_payments_provider_mode_ck
    CHECK (provider_mode IN ('SANDBOX','DEVELOPMENT_MOCK','LIVE'));
COMMIT;
