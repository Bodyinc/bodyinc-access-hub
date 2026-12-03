/**
 * Money rules for a consultation visit and for medicines added onto an order.
 * A normal medicine change is unchanged: the patient pays the package-price difference.
 */

export function assignmentDeltaCents(input: {
  catalogDeltaCents: number;
  replacingConsultation: boolean;
  firstPatientOrder: boolean;
  newPriceCents: number;
  paidCents: number;
}): number {
  if (input.replacingConsultation && input.firstPatientOrder) {
    return input.newPriceCents - input.paidCents;
  }
  return input.catalogDeltaCents;
}

/**
 * What the patient pays after a new-patient consultation credit and an optional promo.
 * The larger credit wins. They do not stack, so the visit fee is not taken off twice.
 */
export function amountDueCents(input: {
  amountCents: number;
  visitCreditCents?: number;
  promoDiscountCents?: number;
}): { dueCents: number; creditCents: number; promoUsed: boolean } {
  const amount = Math.max(0, Math.round(input.amountCents));
  const visit = Math.min(amount, Math.max(0, Math.round(input.visitCreditCents ?? 0)));
  const promo = Math.min(amount, Math.max(0, Math.round(input.promoDiscountCents ?? 0)));
  const credit = Math.max(visit, promo);
  return {
    dueCents: amount - credit,
    creditCents: credit,
    promoUsed: promo > 0 && promo >= visit && credit > visit,
  };
}

export function promoDiscountCents(input: {
  discountType: string;
  percentOff?: number | null;
  amountOffCents?: number | null;
  subtotalCents: number;
}): number {
  const subtotal = Math.max(0, Math.round(input.subtotalCents));
  if (input.discountType === "percent" && input.percentOff != null) {
    return Math.min(subtotal, Math.round((subtotal * Number(input.percentOff)) / 100));
  }
  if (input.discountType === "amount" && input.amountOffCents != null) {
    return Math.min(subtotal, Math.max(0, Math.round(input.amountOffCents)));
  }
  return 0;
}

/** An added line is charged in full unless a new-patient visit credit is passed in. */
export function addedMedicineChargeCents(priceCents: number, creditCents = 0): number {
  return amountDueCents({ amountCents: priceCents, visitCreditCents: creditCents }).dueCents;
}
