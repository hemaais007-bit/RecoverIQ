import { MESSAGE_TYPES } from './types.ts';
import { messageTypeLabel } from './labels.ts';

/** Fixed operator identity for this single-tenant demo; server functions set it. */
export const DEMO_OPERATOR = 'ops@recoveriq.demo';

/** Customer message templates derived from the policy-allowed message types. */
export const MESSAGE_TEMPLATES = MESSAGE_TYPES.map((type) => ({
  type,
  label: messageTypeLabel(type),
}));
