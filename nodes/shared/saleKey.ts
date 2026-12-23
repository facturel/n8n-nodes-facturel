import { createHash } from 'crypto';

/**
 * Turns the sale key into a valid Idempotency-Key. Facturel applies the very same
 * rule on its side, so do not change it: the same sale must always give the same key.
 */
export function normalizeSaleKey(value: unknown): string {
	const text = value === undefined || value === null ? '' : String(value).trim();
	if (text === '') return '';
	if (/^[A-Za-z0-9._:-]{8,64}$/.test(text)) return text;
	return 'v-' + createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 60);
}
