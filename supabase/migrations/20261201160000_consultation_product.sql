-- A consultation the patient buys before a medicine is chosen.
-- It is a shop product, not a pharmacy product. Existing medicines stay unchanged.

ALTER TABLE public.medicines
  ADD COLUMN IF NOT EXISTS consultation_product boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.medicines.consultation_product IS
  'When true, the patient is buying a visit. A provider assigns the medicine afterward. This product is not sent to the pharmacy.';

CREATE OR REPLACE VIEW public.public_medicines
WITH (security_invoker = true) AS
SELECT
  id,
  name,
  short_description,
  long_description,
  image_url,
  from_price_cents,
  important_info,
  notice_text,
  sort_order,
  shop_only,
  consultation_product
FROM public.medicines
WHERE status = 'active' OR shop_only = true
ORDER BY sort_order, created_at;
