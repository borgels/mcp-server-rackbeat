import { z } from 'zod/v4';
import { nestedFailuresAsStatus } from '../errors.js';
import type { UpstreamClient } from './client.js';
import { fillPath, readAll, unwrap } from './resources.js';

/**
 * Invoice control: a supplier invoice against its purchase order, item by item. What is invoiced is compared with
 * what was ordered and what has been received, and the net unit price on the invoice with the one on the purchase
 * order. Amounts are decimal strings with two decimals in the invoice's currency; quantities are numbers in the
 * item's unit; a value Rackbeat did not give is null.
 */

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const num = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())) return Number(value);
  return null;
};

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : null;

const amount = (value: number | null): string | null => (value === null ? null : value.toFixed(2));

/** The item number of a line: `item.number`, else `child_id`. */
const itemOf = (line: Record<string, unknown>): string | null => text(record(line.item).number) ?? text(line.child_id);

/** The net unit price of a line: line_price less its discount. */
function netPrice(line: Record<string, unknown>): number | null {
  const price = num(line.line_price);
  if (price === null) return null;
  const discount = num(line.discount_percentage) ?? 0;
  return Math.round(price * (1 - discount / 100) * 10_000) / 10_000;
}

const ISSUES = [
  'not_on_purchase_order',
  'invoiced_more_than_ordered',
  'invoiced_more_than_received',
  'price_differs',
  'price_unknown',
] as const;

const row = z.strictObject({
  item: z.string().nullable().describe('Item number.'),
  name: z.string().nullable().describe('Item name as on the invoice or purchase order.'),
  invoiced: z.number().nullable().describe('Quantity on this invoice.'),
  ordered: z.number().nullable().describe('Quantity on the purchase order.'),
  received: z.number().nullable().describe('Quantity received on the purchase order so far.'),
  invoicePrice: z.string().nullable().describe('Net unit price on the invoice (after line discount).'),
  orderPrice: z.string().nullable().describe('Net unit price on the purchase order (after line discount).'),
  issues: z.array(z.enum(ISSUES)).describe('What does not match. Empty when the line matches.'),
});

export const invoiceCheckShape = {
  invoice: z.string().describe('Supplier invoice number.'),
  supplierInvoiceNumber: z.string().nullable().describe("The supplier's own invoice number."),
  purchaseOrder: z.string().nullable().describe('The purchase order the invoice is for; null when it is not linked to one.'),
  currency: z.string().nullable(),
  booked: z.boolean().nullable().describe('The invoice is booked.'),
  matches: z.boolean().nullable().describe('Every invoiced line matches the purchase order in quantity and price; null when there is no purchase order.'),
  lines: z.array(row).describe('One row per item on the invoice, then items on the purchase order that are not on the invoice (with invoiced 0).'),
  complete: z.boolean().describe('false when there were more lines than were read.'),
};

/** Quantities and prices of the lines of one document, summed per item. */
function byItem(lines: Record<string, unknown>[]) {
  const items = new Map<string, { name: string | null; quantity: number | null; received: number | null; prices: Set<number | null> }>();
  for (const line of lines) {
    const item = itemOf(line) ?? `line ${text(line.id) ?? '?'}`;
    const entry = items.get(item) ?? { name: text(line.name), quantity: 0, received: 0, prices: new Set<number | null>() };
    const quantity = num(line.quantity);
    const received = num(line.quantity_received);
    entry.quantity = entry.quantity === null || quantity === null ? null : entry.quantity + quantity;
    entry.received = entry.received === null || received === null ? null : entry.received + received;
    entry.prices.add(netPrice(line));
    items.set(item, entry);
  }
  return items;
}

/** The one price of an item, or null when its lines have different prices or none. */
const onePrice = (prices: Set<number | null>): number | null => (prices.size === 1 ? ([...prices][0] ?? null) : null);

export async function checkSupplierInvoice(client: UpstreamClient, input: { number: string }) {
  const invoice = unwrap(nestedFailuresAsStatus(await client.get(fillPath('/supplier-invoices/{number}', input))), 'supplier_invoice');
  const purchaseOrder = text(invoice.purchase_order_id) ?? text(record(invoice.purchase_order).number);
  const invoiceLines = await readAll(client, fillPath('/supplier-invoices/{number}/lines', input), 'supplier_invoice_lines');
  const orderLines = purchaseOrder
    ? await readAll(client, fillPath('/purchase-orders/{number}/lines', { number: purchaseOrder }), 'purchase_order_lines')
    : { rows: [], complete: true };

  const invoiced = byItem(invoiceLines.rows);
  const ordered = byItem(orderLines.rows);
  const lines: Array<z.infer<typeof row>> = [];
  for (const [item, entry] of invoiced) {
    const order = ordered.get(item);
    const invoicePrice = onePrice(entry.prices);
    const orderPrice = order ? onePrice(order.prices) : null;
    const issues: Array<(typeof ISSUES)[number]> = [];
    if (purchaseOrder && !order) issues.push('not_on_purchase_order');
    if (order) {
      if (entry.quantity !== null && order.quantity !== null && entry.quantity > order.quantity) issues.push('invoiced_more_than_ordered');
      if (entry.quantity !== null && order.received !== null && entry.quantity > order.received) issues.push('invoiced_more_than_received');
      if (invoicePrice === null || orderPrice === null) issues.push('price_unknown');
      else if (Math.abs(invoicePrice - orderPrice) >= 0.005) issues.push('price_differs');
    }
    lines.push({
      item: item.startsWith('line ') ? null : item,
      name: entry.name ?? order?.name ?? null,
      invoiced: entry.quantity,
      ordered: order?.quantity ?? null,
      received: order?.received ?? null,
      invoicePrice: amount(invoicePrice),
      orderPrice: amount(orderPrice),
      issues,
    });
  }
  for (const [item, order] of ordered) {
    if (invoiced.has(item)) continue;
    lines.push({
      item: item.startsWith('line ') ? null : item,
      name: order.name,
      invoiced: 0,
      ordered: order.quantity,
      received: order.received,
      invoicePrice: null,
      orderPrice: amount(onePrice(order.prices)),
      issues: [],
    });
  }

  return {
    invoice: text(invoice.number) ?? input.number,
    supplierInvoiceNumber: text(invoice.invoice_number),
    purchaseOrder,
    currency: text(invoice.currency),
    booked: typeof invoice.is_booked === 'boolean' ? invoice.is_booked : null,
    matches: purchaseOrder ? lines.every(line => line.issues.length === 0) : null,
    lines,
    complete: invoiceLines.complete && orderLines.complete,
  };
}
