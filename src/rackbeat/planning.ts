import { z } from 'zod/v4';
import type { QueryValue, UpstreamClient } from './client.js';
import { fillPath, readAll, todayInDenmark } from './resources.js';

/**
 * Answers in a fixed form to the daily planning questions that otherwise take many calls: what to buy from each
 * supplier, what is on its way, and which orders can be shipped. Each reads whole lists (readAll) before it filters,
 * so nothing is missed because it was on a later page. Quantities are numbers in the item's unit; a value Rackbeat
 * did not give is null; dates are YYYY-MM-DD.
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

/** The date part (YYYY-MM-DD) of a Rackbeat date or time. */
const day = (value: unknown): string | null => {
  const match = typeof value === 'string' ? /^(\d{4}-\d{2}-\d{2})/.exec(value) : null;
  return match ? match[1]! : null;
};

const party = z.strictObject({ number: z.string().nullable(), name: z.string().nullable() });
const partyOf = (value: unknown) => {
  const entry = record(value);
  return Object.keys(entry).length === 0 ? null : { number: text(entry.number), name: text(entry.name) };
};

// ---------------------------------------------------------------------------------------------------------------
// Reorder suggestion

const suggestionLine = z.strictObject({
  number: z.string().nullable().describe('Item number.'),
  name: z.string().nullable(),
  unit: z.string().nullable(),
  expectedStock: z.number().nullable().describe('Expected stock after open sales, purchase and production orders.'),
  minStock: z.number().nullable(),
  minOrder: z.number().nullable(),
  suggestedQuantity: z.number().nullable().describe('Up to the minimum stock, at least the minimum order; null when Rackbeat gave too little to say.'),
  now: z.boolean().describe('Rackbeat says to reorder now (otherwise soon).'),
});

export const reorderSuggestionShape = {
  suppliers: z
    .array(
      z.strictObject({
        supplier: party.nullable().describe("The item's default supplier; null for items without one."),
        lines: z.array(suggestionLine),
        purchaseOrderLines: z
          .array(z.strictObject({ item_id: z.string(), quantity: z.number() }))
          .describe('The lines with a suggested quantity, ready for create_purchase_order with this supplier.'),
      }),
    )
    .describe('One group per supplier.'),
  complete: z.boolean().describe('false when the report had more pages than were read.'),
};

export async function getReorderSuggestion(client: UpstreamClient, input: { supplierNumber?: string; includeSoon?: boolean }) {
  const report = await readAll(client, '/reports/reordering', 'items');
  const groups = new Map<string, { supplier: z.infer<typeof party> | null; lines: Array<z.infer<typeof suggestionLine>> }>();
  for (const item of report.rows) {
    const now = item.should_reorder === true;
    if (!now && !(input.includeSoon !== false && item.reorder_soon === true)) continue;
    const supplier = partyOf(item.default_supplier);
    if (input.supplierNumber !== undefined && supplier?.number !== input.supplierNumber) continue;
    const expectedStock = num(item.expected_stock);
    const minStock = num(item.min_stock);
    const minOrder = num(item.min_order);
    const missing = expectedStock === null || minStock === null ? null : Math.ceil(minStock - expectedStock);
    const suggested = missing === null ? null : Math.max(missing, minOrder ?? 0);
    const key = supplier?.number ?? '';
    const group = groups.get(key) ?? { supplier, lines: [] };
    group.lines.push({
      number: text(item.number),
      name: text(item.name),
      unit: text(record(item.unit).name),
      expectedStock,
      minStock,
      minOrder,
      suggestedQuantity: suggested !== null && suggested > 0 ? suggested : null,
      now,
    });
    groups.set(key, group);
  }
  return {
    suppliers: [...groups.values()].map(group => ({
      ...group,
      purchaseOrderLines: group.lines.flatMap(line =>
        line.number !== null && line.suggestedQuantity !== null ? [{ item_id: line.number, quantity: line.suggestedQuantity }] : [],
      ),
    })),
    complete: report.complete,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// On the way

/** At most this many purchase orders have their lines read in one call. */
export const MAX_PURCHASE_ORDERS = 50;

const incomingLine = z.strictObject({
  purchaseOrder: z.string().nullable(),
  supplier: party.nullable(),
  item: z.string().nullable(),
  name: z.string().nullable(),
  ordered: z.number().nullable(),
  received: z.number().nullable(),
  outstanding: z.number().nullable().describe('Ordered less received.'),
  expected: z.string().nullable().describe('Expected delivery date: on the line, else the wanted delivery date of the purchase order.'),
  late: z.boolean().nullable().describe('The expected date has passed.'),
});

export const incomingShape = {
  lines: z.array(incomingLine).describe('Purchase order lines not yet fully received, earliest expected first.'),
  complete: z.boolean().describe(`false when there were more than ${MAX_PURCHASE_ORDERS} open purchase orders, or more lines than were read; narrow by supplier or item.`),
};

export async function getIncoming(client: UpstreamClient, input: { supplierNumber?: string; itemNumber?: string }) {
  const query: Record<string, QueryValue> = { is_booked: true, is_received: false, supplier_number: input.supplierNumber, has_item: input.itemNumber };
  const orders = await readAll(client, '/purchase-orders', 'purchase_orders', query);
  const open = orders.rows.filter(order => order.is_cancelled !== true && order.is_received !== true);
  const today = todayInDenmark();
  const lines: Array<z.infer<typeof incomingLine>> = [];
  let complete = orders.complete && open.length <= MAX_PURCHASE_ORDERS;
  for (const order of open.slice(0, MAX_PURCHASE_ORDERS)) {
    const number = text(order.number);
    if (number === null) continue;
    const orderLines = await readAll(client, fillPath('/purchase-orders/{number}/lines', { number }), 'purchase_order_lines');
    complete &&= orderLines.complete;
    for (const line of orderLines.rows) {
      const item = text(record(line.item).number) ?? text(line.child_id);
      if (input.itemNumber !== undefined && item !== input.itemNumber) continue;
      const ordered = num(line.quantity);
      const received = num(line.quantity_received);
      const outstanding = ordered === null ? null : ordered - (received ?? 0);
      if (outstanding !== null && outstanding <= 0) continue;
      const expected = day(line.delivery_date) ?? day(order.preferred_delivery_date);
      lines.push({
        purchaseOrder: number,
        supplier: partyOf(order.supplier),
        item,
        name: text(line.name),
        ordered,
        received,
        outstanding,
        expected,
        late: expected === null ? null : expected < today,
      });
    }
  }
  lines.sort((a, b) => (a.expected ?? '9999').localeCompare(b.expected ?? '9999'));
  return { lines, complete };
}

// ---------------------------------------------------------------------------------------------------------------
// Can we deliver

const STATUSES = ['in_stock', 'partly_in_stock', 'on_its_way', 'short', 'unknown'] as const;

const deliveryLine = z.strictObject({
  order: z.string().nullable(),
  customer: party.nullable(),
  item: z.string().nullable(),
  name: z.string().nullable(),
  toShip: z.number().nullable().describe('Ordered less shipped.'),
  fromStock: z.number().nullable().describe('What stock covers, after earlier orders have had theirs.'),
  fromIncoming: z.number().nullable().describe('What purchase orders not yet received cover of the rest.'),
  deliveryDate: z.string().nullable().describe('Delivery date of the line, else of the order.'),
  status: z.enum(STATUSES).describe('in_stock: all from stock; partly_in_stock: some from stock (fromIncoming says how much of the rest is on its way); on_its_way: the rest is on purchase orders; short: not covered; unknown: Rackbeat gave too little.'),
});

export const deliveryShape = {
  lines: z.array(deliveryLine).describe('Unshipped lines of booked orders, earliest delivery date first; stock goes to the earliest first.'),
  orders: z
    .array(z.strictObject({ order: z.string().nullable(), customer: party.nullable(), deliveryDate: z.string().nullable(), canShipInFull: z.boolean() }))
    .describe('Per order: whether every unshipped line can be shipped from stock now.'),
  complete: z.boolean().describe('false when there were more lines than were read: narrow by customer, item or date.'),
};

export async function getDeliveryStatus(client: UpstreamClient, input: { customerNumber?: string; itemNumber?: string; deliveryDateTo?: string }) {
  // Stock goes to the earliest orders first, so every unshipped line of an item is read, not only the customer's.
  const query: Record<string, QueryValue> = {
    is_booked: true,
    has_item: input.itemNumber,
    order_delivery_date_to: input.deliveryDateTo ? `${input.deliveryDateTo} 23:59:59` : undefined,
  };
  const unshipped = await readAll(client, '/orders/unshipped-lines', 'order_lines', query);
  const rows = unshipped.rows
    .map(line => {
      const order = record(line.order);
      const quantities = record(line.quantities);
      const ordered = num(quantities.ordered);
      const shipped = num(quantities.shipped);
      return {
        line,
        order,
        item: record(line.item),
        toShip: ordered === null ? null : ordered - (shipped ?? 0),
        deliveryDate: day(line.delivery_date) ?? day(order.deliver_at) ?? day(order.order_date),
      };
    })
    .filter(row => row.order.status === undefined || record(row.order.status).is_cancelled !== true)
    .sort((a, b) => (a.deliveryDate ?? '9999').localeCompare(b.deliveryDate ?? '9999'));

  const stockLeft = new Map<string, number | null>();
  const incomingLeft = new Map<string, number | null>();
  const lines: Array<z.infer<typeof deliveryLine>> = [];
  for (const row of rows) {
    const item = text(row.item.number);
    if (input.itemNumber !== undefined && item !== input.itemNumber) continue;
    if (item !== null && !stockLeft.has(item)) {
      stockLeft.set(item, num(row.item.stock_quantity));
      incomingLeft.set(item, num(row.item.purchased_quantity));
    }
    const stock = item === null ? null : (stockLeft.get(item) ?? null);
    const incoming = item === null ? null : (incomingLeft.get(item) ?? null);
    let fromStock: number | null = null;
    let fromIncoming: number | null = null;
    let status: (typeof STATUSES)[number] = 'unknown';
    if (row.toShip !== null && stock !== null) {
      fromStock = Math.max(0, Math.min(row.toShip, stock));
      const rest = row.toShip - fromStock;
      fromIncoming = Math.max(0, Math.min(rest, incoming ?? 0));
      stockLeft.set(item!, stock - fromStock);
      incomingLeft.set(item!, (incoming ?? 0) - fromIncoming);
      status = rest === 0 ? 'in_stock' : fromStock > 0 ? 'partly_in_stock' : rest === fromIncoming ? 'on_its_way' : 'short';
    }
    if (input.customerNumber !== undefined && text(record(row.order.customer).number) !== input.customerNumber) continue;
    lines.push({
      order: text(row.order.number),
      customer: partyOf(row.order.customer),
      item,
      name: text(row.line.text) ?? text(row.item.name),
      toShip: row.toShip,
      fromStock,
      fromIncoming,
      deliveryDate: row.deliveryDate,
      status,
    });
  }

  const orders = new Map<string, { order: string | null; customer: z.infer<typeof party> | null; deliveryDate: string | null; canShipInFull: boolean }>();
  for (const line of lines) {
    const key = line.order ?? '';
    const entry = orders.get(key) ?? { order: line.order, customer: line.customer, deliveryDate: line.deliveryDate, canShipInFull: true };
    entry.canShipInFull &&= line.status === 'in_stock';
    orders.set(key, entry);
  }
  return { lines, orders: [...orders.values()], complete: unshipped.complete };
}
