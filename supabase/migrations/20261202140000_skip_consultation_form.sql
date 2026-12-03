-- Testing switch, same kind of flag as shop_only.
-- When it is on, the patient does not have to fill the consultation form.

ALTER TABLE public.medicines
  ADD COLUMN IF NOT EXISTS skip_consultation_form boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.medicines.skip_consultation_form IS
  'When true, the consultation intake form is skipped so testing can continue to the next step.';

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
  consultation_product,
  skip_consultation_form
FROM public.medicines
WHERE status = 'active' OR shop_only = true
ORDER BY sort_order, created_at;
