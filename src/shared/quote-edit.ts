import type { Quote } from './types.js';

export const quoteEditFields = [
  'name', 'service', 'email', 'phone', 'quoteDate', 'value', 'status',
  'consent', 'preferredChannel', 'notes',
] as const satisfies readonly (keyof Quote)[];

// Include the editable fields as well as timestamps: the virtual test clock
// (or rapid successive writes) can leave two different revisions with the same updatedAt.
export function quoteEditVersion(quote: Quote): string {
  return JSON.stringify([quote.updatedAt, quote.lastReplyAt, ...quoteEditFields.map(key => quote[key])]);
}

export function quoteEditChanges(original: Quote, edited: Quote): Partial<Quote> {
  const changes = Object.fromEntries(quoteEditFields
    .filter(key => original[key] !== edited[key])
    .map(key => [key, edited[key]])) as Partial<Quote>;
  // Changing either contact clears consent in the editor. If the operator explicitly
  // rechecks consent, send that fresh decision even when it equals the original value.
  if ('email' in changes || 'phone' in changes) changes.consent = edited.consent;
  return changes;
}
