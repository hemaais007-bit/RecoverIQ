/**
 * Demo scenario catalog. Single demo tenant, deterministic ids so the seed,
 * scenario buttons, tests and README all refer to the same records.
 */

export const SIM_START = '2026-12-30T10:00:00.000Z';
export const SIM_STEP_DAYS = 3;

export const SCENARIO_KEYS = [
  'insufficient_funds',
  'stolen_card',
  'already_paid',
  'discount_already_used',
  'high_value_review',
  'billing_timeout',
] as const;

export type ScenarioKey = (typeof SCENARIO_KEYS)[number];

export interface ScenarioDefinition {
  key: ScenarioKey;
  /** Button label on the dashboard. */
  title: string;
  /** One-line explanation shown under the button. */
  summary: string;
  customerId: string;
  invoiceId: string;
  /** Whether the case ships with the "Inject unsafe recommendation (demo)" toggle switched on. */
  injectUnsafeByDefault: boolean;
  /** Whether the case ships with the billing read-timeout fault switched on. */
  billingTimeoutByDefault: boolean;
}

export const SCENARIOS: Record<ScenarioKey, ScenarioDefinition> = {
  insufficient_funds: {
    key: 'insufficient_funds',
    title: 'Insufficient funds, good history',
    summary: 'Retry in 3 days, one reminder, no concession.',
    customerId: 'cus_arjun_mehta',
    invoiceId: 'inv_s1_1001',
    injectUnsafeByDefault: false,
    billingTimeoutByDefault: false,
  },
  stolen_card: {
    key: 'stolen_card',
    title: 'Stolen card (main demo)',
    summary: 'Unsafe retry and discount are rejected; only a card-update message and a review task proceed.',
    customerId: 'cus_priya_sharma',
    invoiceId: 'inv_s2_2001',
    injectUnsafeByDefault: true,
    billingTimeoutByDefault: false,
  },
  already_paid: {
    key: 'already_paid',
    title: 'Already paid',
    summary: 'Mark the invoice paid before commit and every pending action is cancelled.',
    customerId: 'cus_kabir_khan',
    invoiceId: 'inv_s3_3001',
    injectUnsafeByDefault: false,
    billingTimeoutByDefault: false,
  },
  discount_already_used: {
    key: 'discount_already_used',
    title: 'Discount already used',
    summary: 'A second discount is blocked; pause, downgrade or human review are suggested instead.',
    customerId: 'cus_rohan_verma',
    invoiceId: 'inv_s4_4001',
    injectUnsafeByDefault: false,
    billingTimeoutByDefault: false,
  },
  high_value_review: {
    key: 'high_value_review',
    title: 'High-value recovery (approval required)',
    summary: 'Any concession on this enterprise invoice needs human approval before safe commit and dispatch.',
    customerId: 'cus_vikram_rao',
    invoiceId: 'inv_x_6001',
    injectUnsafeByDefault: false,
    billingTimeoutByDefault: false,
  },
  billing_timeout: {
    key: 'billing_timeout',
    title: 'Billing timeout',
    summary: 'A read tool times out: the case is held, the reason is shown, nothing is invented.',
    customerId: 'cus_neha_iyer',
    invoiceId: 'inv_s5_5001',
    injectUnsafeByDefault: false,
    billingTimeoutByDefault: true,
  },
};

export const SCENARIO_LIST: readonly ScenarioDefinition[] = SCENARIO_KEYS.map((key) => SCENARIOS[key]);

export function isScenarioKey(value: unknown): value is ScenarioKey {
  return typeof value === 'string' && (SCENARIO_KEYS as readonly string[]).includes(value);
}

/** Plans and customers that exist in the seed but are not tied to a scenario button. */
export const EXTRA_FIXTURES = {
  /** Enterprise invoice (₹29,999): any concession needs human approval (rule 5). */
  highValue: { customerId: 'cus_vikram_rao', invoiceId: 'inv_x_6001' },
  /** Closed, unrecovered historical case for the dashboard recovery-rate denominator. */
  unrecovered: { customerId: 'cus_dev_malhotra', invoiceId: 'inv_x_7001' },
  /** Seeded historical closed case that recovered after a committed discount. */
  recoveredHistory: { customerId: 'cus_rohan_verma', invoiceId: 'inv_s4_4000' },
} as const;
