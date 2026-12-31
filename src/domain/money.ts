/**
 * Money helpers. All amounts are integer paise; no floating point rupees are
 * ever stored, summed or compared.
 */

import { RUPEE_PAISE } from './policy/config.ts';

const inrFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

/** True for a whole, finite, non-negative number of paise. */
export function isPaise(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** ₹499 → 49900. Refuses non-integer rupee input so paise never go fractional. */
export function rupeesToPaise(rupees: number): number {
  if (!Number.isSafeInteger(rupees)) {
    throw new Error(`Rupee amount must be a whole number, got ${rupees}`);
  }
  return rupees * RUPEE_PAISE;
}

/** ₹1,499.50 for 149950 paise. */
export function formatPaise(paise: number): string {
  return inrFormatter.format(paise / RUPEE_PAISE);
}

/** Floor of `percent`% of `amountPaise`, as integer paise. */
export function percentOfPaise(amountPaise: number, percent: number): number {
  return Math.floor((amountPaise * percent) / 100);
}
