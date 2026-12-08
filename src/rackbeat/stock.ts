import { z } from 'zod/v4';
import { nestedFailuresAsStatus } from '../errors.js';
import type { UpstreamClient } from './client.js';
import { fillPath, readAll, unwrap } from './resources.js';

/**
 * The answers in a fixed form for the most asked stock questions ("how many do we have", "what must we reorder").
 * Quantities are numbers as Rackbeat gives them, in the item's unit; a value Rackbeat did not give is null. Numbers
 * are strings. Prices are left out: Rackbeat gives them without a currency.
 */

const quantity = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())) return Number(value);
  return null;
};

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : null;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const nullableQuantity = (describe: string) => z.number().nullable().describe(describe);

export const stockStatusShape = {
  number: z.string().describe('Item number.'),
  name: z.string().nullable().describe('Item name.'),
  unit: z.string().nullable().describe('Unit the quantities are in.'),
  inStock: nullableQuantity('Physically in stock, all locations.'),
  available: nullableQuantity('In stock minus what is reserved for orders and production; negative when more is promised than there is.'),
  onSalesOrders: nullableQuantity('Reserved for booked sales orders, not yet shipped.'),
  onPurchaseOrders: nullableQuantity('On purchase orders, not yet received.'),
  usedInProduction: nullableQuantity('Reserved for production orders.'),
  minStock: nullableQuantity('Minimum stock set on the item.'),
  minOrder: nullableQuantity('Minimum order quantity set on the item.'),
  belowMinimum: z.boolean().nullable().describe('Available plus on purchase orders is below the minimum stock.'),
  defaultSupplier: z.strictObject({ number: z.string().nullable(), name: z.string().nullable() }).nullable(),
  defaultLocation: z.strictObject({ number: z.string().nullable(), name: z.string().nullable() }).nullable(),
  barred: z.boolean().nullable().describe('The item is barred (not to be sold or bought).'),
};

function party(value: unknown): { number: string | null; name: string | null } | null {
  const entry = record(value);
  if (Object.keys(entry).length === 0) return null;
  return { number: text(entry.number), name: text(entry.name) };
}

export function stockStatusOf(item: Record<string, unknown>, fallbackNumber: string) {
  const available = quantity(item.available_quantity);
  const purchased = quantity(item.purchased_quantity);
  const minStock = quantity(item.min_stock);
  return {
    number: text(item.number) ?? fallbackNumber,
    name: text(item.name),
    unit: text(record(item.unit).name),
    inStock: quantity(item.stock_quantity),
    available,
    onSalesOrders: quantity(item.in_order_quantity),
    onPurchaseOrders: purchased,
    usedInProduction: quantity(item.used_in_production_quantity),
    minStock,
    minOrder: quantity(item.min_order),
    belowMinimum: available === null || minStock === null ? null : available + (purchased ?? 0) < minStock,
    defaultSupplier: party(item.default_supplier),
    defaultLocation: party(item.default_location),
    barred: typeof item.is_barred === 'boolean' ? item.is_barred : null,
  };
}

/** Stock status of one product or bill of materials (`/items/{number}` covers both). */
export async function getStockStatus(client: UpstreamClient, input: { number: string }) {
  const answer = nestedFailuresAsStatus(await client.get(fillPath('/items/{number}', input)));
  // Rackbeat wraps the item under its type's key; take whichever object holds the stock fields.
  const outer = record(answer);
  const item =
    [outer.item, outer.product, outer.lot, outer].map(record).find(candidate => 'stock_quantity' in candidate || 'number' in candidate) ??
    unwrap(answer, 'item');
  return stockStatusOf(item, input.number);
}

const reorderRow = z.strictObject({
  number: z.string().nullable(),
  name: z.string().nullable(),
  unit: z.string().nullable(),
  currentStock: z.number().nullable().describe('In stock now.'),
  expectedStock: z.number().nullable().describe('Expected stock after open sales, purchase and production orders.'),
  minStock: z.number().nullable(),
  minOrder: z.number().nullable(),
  shouldReorder: z.boolean().nullable().describe('Rackbeat says to reorder now.'),
  reorderSoon: z.boolean().nullable().describe('Rackbeat says to reorder soon.'),
  defaultSupplier: z.strictObject({ number: z.string().nullable(), name: z.string().nullable() }).nullable(),
});

export const reorderListShape = {
  items: z.array(reorderRow).describe('Items on this page of the reordering report.'),
  page: z.number().nullable(),
  pages: z.number().nullable(),
  total: z.number().nullable().describe('Items in the whole report.'),
};

export async function getReorderList(
  client: UpstreamClient,
  input: { onlyToReorder?: boolean; page?: number; limit?: number },
) {
  const rowOf = (item: Record<string, unknown>) => ({
    number: text(item.number),
    name: text(item.name),
    unit: text(record(item.unit).name),
    currentStock: quantity(item.current_stock),
    expectedStock: quantity(item.expected_stock),
    minStock: quantity(item.min_stock),
    minOrder: quantity(item.min_order),
    shouldReorder: typeof item.should_reorder === 'boolean' ? item.should_reorder : null,
    reorderSoon: typeof item.reorder_soon === 'boolean' ? item.reorder_soon : null,
    defaultSupplier: party(item.default_supplier),
  });
  if (input.onlyToReorder === false) {
    const answer = record(nestedFailuresAsStatus(await client.get('/reports/reordering', { page: input.page, limit: input.limit })));
    return {
      items: (Array.isArray(answer.items) ? answer.items : []).map(record).map(rowOf),
      page: quantity(answer.page),
      pages: quantity(answer.pages),
      total: quantity(answer.total),
    };
  }
  // The whole report is read and filtered first, then paged, so no item to reorder hides on a later page.
  const report = await readAll(client, '/reports/reordering', 'items');
  const rows = report.rows.map(rowOf).filter(row => row.shouldReorder === true || row.reorderSoon === true);
  const limit = input.limit ?? 50;
  const page = input.page ?? 1;
  return {
    items: rows.slice((page - 1) * limit, page * limit),
    page,
    pages: Math.max(1, Math.ceil(rows.length / limit)),
    total: rows.length,
  };
}
