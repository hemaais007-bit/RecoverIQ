import { formatPaise } from './money.ts';
import { MESSAGE_TYPES, type MessageType } from './types.ts';

/**
 * Customer-facing text is generated exclusively by code from fixed templates.
 * A model only ever chooses a message *type*; it never writes, edits or
 * parameterises this text. Values come from database rows (customer name,
 * plan name, invoice id, invoice amount) and nothing else.
 */
export interface MessageRenderValues {
  customerName: string;
  planName: string;
  invoiceId: string;
  amountPaise: number;
}

type Template = (v: MessageRenderValues) => string;

const TEMPLATES: Record<MessageType, Template> = {
  payment_reminder: (v) =>
    `Hi ${v.customerName}, we could not process your payment of ${formatPaise(v.amountPaise)} for invoice ${v.invoiceId} (${v.planName} plan). Please make sure funds are available or update your payment method.`,
  card_update_request: (v) =>
    `Hi ${v.customerName}, please update the card on file for your ${v.planName} plan so we can collect the ${formatPaise(v.amountPaise)} due on invoice ${v.invoiceId}. You can do this from your billing settings.`,
  discount_offer: (v) =>
    `Hi ${v.customerName}, we can offer a discount on the ${formatPaise(v.amountPaise)} due on your ${v.planName} plan invoice ${v.invoiceId}. Reply to this message and we will apply it.`,
  plan_change_offer: (v) =>
    `Hi ${v.customerName}, we can move your ${v.planName} plan to a lower-priced plan so invoice ${v.invoiceId} (${formatPaise(v.amountPaise)} due) is easier to manage. Reply to this message to change plans.`,
};

/** Deterministic generated text must never contain these words (fraud rule 1). */
export const FORBIDDEN_CUSTOMER_WORDS = ['stolen', 'theft', 'fraud', 'fraudulent'] as const;

export interface RenderedMessage {
  messageType: MessageType;
  body: string;
}

export function renderCustomerMessage(
  messageType: MessageType,
  values: MessageRenderValues,
): RenderedMessage {
  if (!isKnownMessageType(messageType)) {
    throw new Error(`Unknown message type: ${String(messageType)}`);
  }
  const template = TEMPLATES[messageType];
  return { messageType, body: template(values) };
}

function isKnownMessageType(value: string): value is MessageType {
  return (MESSAGE_TYPES as readonly string[]).includes(value);
}
