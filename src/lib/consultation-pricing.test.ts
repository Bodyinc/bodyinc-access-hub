import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { addedMedicineChargeCents, amountDueCents, assignmentDeltaCents } from "./consultation-pricing.ts";

const medicine = 20_000;

// 1. Assigning a medicine after a consultation.
assert.equal(
  assignmentDeltaCents({
    catalogDeltaCents: medicine - 8_000,
    replacingConsultation: true,
    firstPatientOrder: true,
    newPriceCents: medicine,
    paidCents: 0,
  }),
  medicine,
  "a free first visit charges the medicine once",
);
assert.equal(
  assignmentDeltaCents({
    catalogDeltaCents: medicine - 8_000,
    replacingConsultation: true,
    firstPatientOrder: true,
    newPriceCents: medicine,
    paidCents: 8_000,
  }),
  medicine - 8_000,
  "a paid first visit credits the $80",
);
assert.equal(
  assignmentDeltaCents({
    catalogDeltaCents: medicine - 8_000,
    replacingConsultation: true,
    firstPatientOrder: false,
    newPriceCents: medicine,
    paidCents: 8_000,
  }),
  medicine - 8_000,
  "a returning visit still credits the catalog $80",
);
assert.equal(
  assignmentDeltaCents({
    catalogDeltaCents: 5_000,
    replacingConsultation: false,
    firstPatientOrder: true,
    newPriceCents: medicine,
    paidCents: 0,
  }),
  5_000,
  "a normal medicine change keeps the package difference",
);

// 2. Adding a medicine charges full price unless this is the new patient's visit credit.
assert.equal(addedMedicineChargeCents(medicine), medicine);
assert.equal(addedMedicineChargeCents(0), 0);
assert.equal(addedMedicineChargeCents(medicine, 8_000), medicine - 8_000);
assert.equal(
  amountDueCents({ amountCents: medicine, visitCreditCents: 8_000, promoDiscountCents: 5_000 }).dueCents,
  medicine - 8_000,
  "a smaller promo does not replace the consultation credit",
);
assert.equal(
  amountDueCents({ amountCents: medicine, visitCreditCents: 8_000, promoDiscountCents: 10_000 }).dueCents,
  medicine - 10_000,
  "a larger promo replaces the consultation credit",
);
assert.equal(
  amountDueCents({ amountCents: medicine, visitCreditCents: 8_000, promoDiscountCents: 10_000 }).promoUsed,
  true,
);

const requests = readFileSync(new URL("./requests.functions.ts", import.meta.url), "utf8");
const addStart = requests.indexOf("export const addRequestMedicine");
const addFn = requests.slice(addStart, addStart + 12000);
assert.ok(addFn.includes("addedMedicineChargeCents"), "add medicine prices the new line");
assert.ok(addFn.includes("newPatientVisitCreditCents"), "a new patient's add-on deducts the visit fee");
assert.equal(addFn.includes("subscription_id:"), false, "an added line does not copy the consult subscription");
assert.ok(addFn.includes("awaiting_additional_payment"), "a priced add-on waits for payment");
assert.ok(
  requests.includes("Assign a medicine before sending this visit to the pharmacy."),
  "a visit product is not sent to the pharmacy",
);

const room = readFileSync(
  new URL("../components/consultation/consultation-room-page.tsx", import.meta.url),
  "utf8",
);
const review = readFileSync(
  new URL("../components/admin/request-review-panel.tsx", import.meta.url),
  "utf8",
);
assert.ok(room.includes("Add med") && room.includes('intent="add"'), "consultation room can add a medicine");
assert.ok(
  review.includes("Add extra medicine") && review.includes('intent="add"'),
  "order review can add a medicine",
);

const env = Object.fromEntries(
  readFileSync("C:/Users/alemt/patient-portal/.env.local", "utf8")
    .split(/\r?\n/)
    .filter((line) => line && !line.startsWith("#") && line.includes("="))
    .map((line) => {
      const i = line.indexOf("=");
      return [line.slice(0, i).trim(), line.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    }),
);
const headers = {
  apikey: env.SUPABASE_SERVICE_ROLE_KEY,
  Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
};
const base = env.NEXT_PUBLIC_SUPABASE_URL;

async function rest(path: string) {
  const response = await fetch(`${base}/rest/v1/${path}`, { headers });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

const listed = await rest(
  "medicines?select=id,name,status,is_active,requires_consultation,show_to_providers,from_price_cents,lf_product_id&name=eq.Consultation",
);
assert.equal(listed.status, 200, "consultation product can be loaded");
const product = listed.body?.[0];
assert.ok(product, "Consultation is in the catalog");
assert.equal(product.status, "active");
assert.equal(product.is_active, true);
assert.equal(product.requires_consultation, true);
assert.equal(product.show_to_providers, false);
assert.equal(product.from_price_cents, 8000);
assert.equal(product.lf_product_id, null);

const priced = await rest(
  `packages?select=price,is_active,stripe_price_id&medicine_id=eq.${product.id}&is_active=eq.true`,
);
assert.equal(Number(priced.body?.[0]?.price), 80);
assert.ok(priced.body?.[0]?.stripe_price_id, "checkout has a Stripe price");

const category = await rest(
  "medication_categories?select=slug,is_active&slug=eq.consultation",
);
assert.equal(category.body?.[0]?.is_active, true);

const column = await rest("medicines?select=consultation_product&limit=1");
const columnReady = column.status === 200;
console.log(
  JSON.stringify(
    {
      pricing: "pass",
      addMedicine: "pass",
      catalog: "pass",
      consultationProductColumn: columnReady ? "present" : "missing",
    },
    null,
    2,
  ),
);
