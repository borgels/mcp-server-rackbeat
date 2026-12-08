import { z } from 'zod/v4';
import { nestedFailuresAsStatus } from '../errors.js';
import { encodeNumberSegment } from '../path-params.js';
import type { QueryValue, UpstreamClient } from './client.js';

/**
 * Calls to the Rackbeat API. Thin: build the path and query from validated input, call the client and return
 * Rackbeat's answer as it came. Every caller-supplied path segment goes through encodeNumberSegment (encoded twice).
 *
 * Rackbeat's conventions (developer.rackbeat.com, read 08.12.2026): lists answer 206 with `total`, `pages`, `limit`
 * and `page` next to the records; `page` and `limit` page through them (20 by default); `fields` picks the fields to
 * return; `search` is a free-text filter. Records are named by their number.
 */

/**
 * A record's number as Rackbeat shows it (an order, a product, a customer). Numbers are often digits, not always: an
 * item number can be `ABC/123+DEF`.
 */
export const numberSchema = z
  .union([
    z
      .string()
      .trim()
      .min(1)
      .max(100)
      // A number may hold / + ? or spaces (item numbers often do): it goes into a path encoded twice (fillPath). Only
      // control characters, and . or .. alone, are refused.
      .regex(/^(?!\.{1,2}$)[^\u0000-\u001f\u007f]+$/, 'Invalid number: no control characters, and not . or .. alone'),
    z.number().int().nonnegative(),
  ])
  .transform(value => String(value));

/** Today's date in Denmark (YYYY-MM-DD), where Rackbeat's accounts keep their dates; never the UTC date. */
export function todayInDenmark(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Copenhagen', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/**
 * How far back a stock change may be dated. Rackbeat takes any date, and a stock adjustment, move or count dated
 * long ago changes stock values in periods that are usually closed in the accounts; Rackbeat's API does not say which
 * periods are closed. A month covers a count or a correction made after the turn of the month.
 */
export const MAX_BACKDATE_DAYS = 31;

/** The day `days` days before the date (YYYY-MM-DD). */
function daysBefore(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day - days)).toISOString().slice(0, 10);
}

/** Why a stock change may not have this date, or undefined when it may: not in the future, not more than a month back. */
export function stockDateProblem(date: string, now: Date = new Date()): string | undefined {
  const today = todayInDenmark(now);
  if (date > today) return 'the date is in the future';
  if (date < daysBefore(today, MAX_BACKDATE_DAYS)) return `the date is more than ${MAX_BACKDATE_DAYS} days back, in a period that is usually closed`;
  return undefined;
}

/** A date, YYYY-MM-DD. */
export const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date as YYYY-MM-DD');

/** A quantity or an amount as Rackbeat takes it: a number, sent as it is. */
export const quantitySchema = z.number().finite().gte(-1e12).lte(1e12);

/** The paging and field selection every list tool takes. */
export const pageShape = {
  page: z.number().int().min(1).max(100_000).optional().describe('Page number, from 1. Default 1.'),
  limit: z.number().int().min(1).max(250).optional().describe('Records per page, 1 to 250. Default 20.'),
  fields: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .regex(/^[A-Za-z0-9_,()]+$/, 'field names, commas and parentheses only')
    .optional()
    .describe(
      'Only these fields, comma separated; nested with parentheses, as in "number,name,lines(item(number),quantity)". Makes the answer much smaller.',
    ),
};

export type PageInput = { page?: number; limit?: number; fields?: string };

/** Fills `{name}` in a path template with encoded values from the input. */
export function fillPath(template: string, input: Readonly<Record<string, unknown>>): string {
  return template.replace(/\{([A-Za-z]+)\}/g, (_, name: string) => {
    const value = input[name];
    if (typeof value !== 'string' && typeof value !== 'number') {
      throw new Error(`Missing ${name}.`);
    }
    return encodeNumberSegment(String(value), name);
  });
}

/** The names of the `{name}` segments in a path template. */
export function pathParams(template: string): string[] {
  return [...template.matchAll(/\{([A-Za-z]+)\}/g)].map(match => match[1] as string);
}

/** Leave out the fields that are undefined, so only what the caller gave is sent. */
export function defined<T extends Record<string, unknown>>(body: T): Partial<T> {
  return Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined)) as Partial<T>;
}

export async function readList(
  client: UpstreamClient,
  path: string,
  input: PageInput,
  query: Record<string, QueryValue> = {},
): Promise<unknown> {
  return nestedFailuresAsStatus(
    await client.get(path, { ...query, page: input.page, limit: input.limit, fields: input.fields }),
  );
}

export async function readOne(client: UpstreamClient, path: string, fields?: string): Promise<unknown> {
  return nestedFailuresAsStatus(await client.get(path, fields ? { fields } : undefined));
}

/** The object under the single key Rackbeat wraps a record in (`{ order: {...} }`), or the answer itself. */
export function unwrap(answer: unknown, key: string): Record<string, unknown> {
  const outer = answer && typeof answer === 'object' && !Array.isArray(answer) ? (answer as Record<string, unknown>) : {};
  const inner = outer[key];
  return inner && typeof inner === 'object' && !Array.isArray(inner) ? (inner as Record<string, unknown>) : outer;
}

/** A line on a sales or purchase document, in Rackbeat's own field names. */
export const documentLine = z.strictObject({
  item_id: numberSchema.describe('Item number (product or bill of materials).'),
  quantity: quantitySchema.describe('Quantity, in the unit of the line.'),
  name: z.string().trim().min(1).max(500).optional().describe("Line text. Default: the item's name."),
  line_price: quantitySchema.optional().describe("Unit price excluding VAT. Default: the item's price."),
  discount_percentage: z.number().min(0).max(100).optional().describe('Discount in percent.'),
  location_id: numberSchema.optional().describe('Location number the stock is taken from or put on.'),
  unit_id: numberSchema.optional().describe('Unit number.'),
  vat_percentage: z.number().min(0).max(100).optional().describe('VAT in percent, when it differs from the default.'),
  variations: z
    .array(z.strictObject({ variation_id: numberSchema, option_id: numberSchema }))
    .max(20)
    .optional()
    .describe('Variation and option of the item, for items with variations.'),
});

/** Rackbeat's VAT zones. */
export const vatZone = z.enum(['domestic', 'eu', 'abroad', 'domestic_exempt']);

/** An address on a document or a customer. */
export const addressSchema = z.strictObject({
  name: z.string().trim().max(200).optional(),
  street: z.string().trim().max(200).optional(),
  street2: z.string().trim().max(200).optional(),
  zipcode: z.string().trim().max(20).optional(),
  city: z.string().trim().max(100).optional(),
  state: z.string().trim().max(100).optional(),
  country: z.string().trim().max(100).optional(),
  email: z.string().trim().max(200).optional(),
  phone: z.string().trim().max(50).optional(),
});

/** Header fields shared by offers, orders and customer invoices, in Rackbeat's names. */
export const salesHeaderShape = {
  heading: z.string().trim().max(500).optional().describe('Heading shown on the document.'),
  note: z.string().trim().max(800).optional().describe('Note shown on the document.'),
  other_reference: z.string().trim().max(80).optional().describe("The customer's reference, such as their order number."),
  currency: z.string().regex(/^[A-Z]{3}$/).optional().describe("ISO 4217 currency code. Default: the customer's."),
  payment_terms_id: numberSchema.optional().describe("Payment terms number. Default: the customer's."),
  delivery_terms: z.string().trim().max(200).optional().describe('Delivery terms.'),
  employee_id: numberSchema.optional().describe('Employee number responsible.'),
  our_reference_id: numberSchema.optional().describe('Employee number shown as our reference.'),
  your_reference_id: numberSchema.optional().describe("Contact number at the customer, shown as the customer's reference."),
  layout_id: numberSchema.optional().describe('Layout number for the PDF.'),
  vat_zone: vatZone.optional().describe("VAT zone. Default: the customer's."),
  delivery_address: addressSchema.optional().describe('Delivery address, when it differs from the customer.'),
};

/** Header fields shared by purchase orders and supplier invoices. */
export const purchaseHeaderShape = {
  heading: z.string().trim().max(500).optional().describe('Heading shown on the document.'),
  note: z.string().trim().max(800).optional().describe('Note shown on the document.'),
  other_reference: z.string().trim().max(80).optional().describe("The supplier's reference."),
  currency: z.string().regex(/^[A-Z]{3}$/).optional().describe("ISO 4217 currency code. Default: the supplier's."),
  payment_terms_id: numberSchema.optional().describe("Payment terms number. Default: the supplier's."),
  delivery_terms: z.string().trim().max(200).optional().describe('Delivery terms.'),
  employee_id: numberSchema.optional().describe('Employee number responsible.'),
  our_reference_id: numberSchema.optional().describe('Employee number shown as our reference.'),
  your_reference_id: numberSchema.optional().describe("Contact number at the supplier."),
  layout_id: numberSchema.optional().describe('Layout number for the PDF.'),
  vat_zone: vatZone.optional().describe("VAT zone. Default: the supplier's."),
  delivery_address: addressSchema.optional().describe('Delivery address, when it differs from our own.'),
};

/** Bank details in Rackbeat's answers (a supplier's `bank_account`). */
const BANK_FIELD = /^(bank_account|bank_account_number|bank_reg_no|bank_reg_number|bank_registration_number|iban|swift|bic|swift_bic)$/i;

/**
 * The answer with bank details left out: each bank field is replaced by `has_<field>`, true when one is set. No tool
 * shows or changes a supplier's bank details; whether one is set is all the AI needs to know.
 */
export function hideBankDetails(value: unknown, depth = 0): unknown {
  if (depth > 32 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(entry => hideBankDetails(entry, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (BANK_FIELD.test(key)) {
      const set = entry !== null && entry !== undefined && entry !== '' && !(typeof entry === 'object' && Object.keys(entry).length === 0);
      out[`has_${key}`] = set;
    } else {
      out[key] = hideBankDetails(entry, depth + 1);
    }
  }
  return out;
}

/** Most pages read by readAll: 40 pages of 250 rows. */
export const READ_ALL_MAX_PAGES = 40;

/**
 * Every row of a list, page by page (250 a page), up to READ_ALL_MAX_PAGES pages. `complete` is false when there
 * were more pages than that, or when a page did not say how many pages there are and was full.
 */
export async function readAll(
  client: UpstreamClient,
  path: string,
  key: string,
  query: Record<string, QueryValue> = {},
): Promise<{ rows: Record<string, unknown>[]; complete: boolean }> {
  const rows: Record<string, unknown>[] = [];
  for (let page = 1; page <= READ_ALL_MAX_PAGES; page += 1) {
    const answer = nestedFailuresAsStatus(await client.get(path, { ...query, page, limit: 250 }));
    const outer = answer && typeof answer === 'object' && !Array.isArray(answer) ? (answer as Record<string, unknown>) : {};
    const found = Array.isArray(outer[key]) ? (outer[key] as unknown[]) : [];
    for (const row of found) if (row && typeof row === 'object' && !Array.isArray(row)) rows.push(row as Record<string, unknown>);
    const pages = typeof outer.pages === 'number' ? outer.pages : undefined;
    if (pages !== undefined ? page >= pages : found.length < 250) return { rows, complete: true };
  }
  return { rows, complete: false };
}
