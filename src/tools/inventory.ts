import { z } from 'zod/v4';
import { READ_TOOL_ANNOTATIONS, WRITE_TOOL_ANNOTATIONS } from '../rackbeat/annotations.js';
import { nestedFailuresAsStatus } from '../errors.js';
import { batchItems, batchOutputShape } from '../batch.js';
import { adjustmentRow, createStockAdjustments, type AdjustmentRow } from '../rackbeat/batches.js';
import type { UpstreamClient } from '../rackbeat/client.js';
import { NotSentError } from '../rackbeat/checks.js';
import { dateSchema, numberSchema, quantitySchema, stockDateProblem, todayInDenmark } from '../rackbeat/resources.js';
import { defineTool, type ToolDefinition } from './define.js';
import { changeTool, filters, listTool } from './factory.js';

const trackedQuantities = {
  batches: z
    .array(z.strictObject({ number: z.string().trim().min(1).max(25), quantity: quantitySchema }))
    .max(100)
    .optional()
    .describe('Batches and quantities, for items with batch control.'),
  serial_numbers: z
    .array(z.strictObject({ number: z.string().trim().min(1).max(25) }))
    .max(500)
    .optional()
    .describe('Serial numbers, for items with serial numbers.'),
};

/** Refuses a stock change dated in the future or more than a month back (stockDateProblem). */
async function checkStockDate(_client: UpstreamClient, input: Record<string, unknown>): Promise<void> {
  const problem = typeof input.regulated_at === 'string' ? stockDateProblem(input.regulated_at) : undefined;
  if (problem) throw new NotSentError(`Not sent: ${problem}. Nothing was changed.`);
}

const inventoryFilters = {
  isBooked: filters.bool('is_booked', 'Booked (true) or drafts (false).'),
  itemNumber: filters.number('item_number', 'Item number.'),
  location: filters.number('location', 'Location number.'),
  dateFrom: filters.date('date_from', 'Date from'),
  dateTo: filters.date('date_to', 'Date to', true),
};


// A write tool here with `functions: []` carries out none of the business functions in src/functions.ts: offers,
// orders, shipments, purchases, stock and production changes are none of them. The ones that bill, credit, post or
// create a supplier name theirs.
export const INVENTORY_TOOLS: ToolDefinition[] = [
  defineTool({
    name: 'rackbeat_list_stock_at_locations',
    title: 'List Stock at Locations (Rackbeat)',
    description: 'What is on one or more locations (warehouse, shelf, bin): the items and their stock on each. For a count list or to see what a shelf holds.',
    inputShape: { locations: z.array(numberSchema).min(1).max(50).describe('Location numbers (see list_settings for locations).') },
    annotations: READ_TOOL_ANNOTATIONS,
    returnsUpstreamContent: true,
    summary: 'Listed stock on locations.',
    upstream: [{ access: 'read', method: 'GET', path: '/locations/get-stock-for-many' }],
    functions: [],
    handler: async (client: UpstreamClient, input: { locations: string[] }) =>
      nestedFailuresAsStatus(await client.get('/locations/get-stock-for-many', { locations: input.locations.join(',') })),
  }),
  listTool({
    name: 'list_inventory_transactions',
    title: 'List Inventory Transactions',
    description: 'Stock movements (in and out, with unit price), newest first. Narrow by item or item group range, adjustment category, and booked or ledger date.',
    path: '/inventory/transactions',
    summary: 'Listed inventory transactions.',
    filters: {
      itemFrom: filters.number('item_from', 'Item number from (with itemTo for one item).'),
      itemTo: filters.number('item_to', 'Item number to.'),
      groupFrom: filters.number('item_group_from', 'Item group number from (with groupTo for one group).'),
      groupTo: filters.number('item_group_to', 'Item group number to.'),
      category: filters.number('regulation_type', 'Adjustment category number (see list_settings), for stock adjustments of that kind.'),
      bookedDateFrom: filters.date('booked_date_from', 'Booked from'),
      bookedDateTo: filters.date('booked_date_to', 'Booked to', true),
      ledgerDateFrom: filters.date('ledger_date_from', 'Ledger date from'),
      ledgerDateTo: filters.date('ledger_date_to', 'Ledger date to', true),
    },
  }),
  listTool({ name: 'list_stock_adjustments', title: 'List Stock Adjustments', description: 'Stock adjustments (regulations) with reason, item, location and quantity.', path: '/inventory-adjustments', summary: 'Listed stock adjustments.', filters: { ...inventoryFilters, category: filters.number('regulation_type', 'Adjustment category number.') } }),
  defineTool({
    name: 'rackbeat_create_stock_adjustments',
    title: 'Create Stock Adjustments (Rackbeat)',
    description:
      'Adjust stock on up to 200 items in one call: add or remove a quantity (damaged, found, used), or set the stock on a location to a counted quantity. Each row is its own adjustment with a reason. Booked at once when book is true; otherwise drafts to book with book_stock_adjustment. Every row is checked before anything is sent; the answer has one outcome per row (ok, failed with the reason, or unknown: may have been made). Repeat only rows that failed.',
    inputShape: {
      items: batchItems(adjustmentRow),
      book: z.boolean().optional().describe('Book the adjustments at once, so stock changes now. Default false: drafts.'),
    },
    outputShape: batchOutputShape(),
    annotations: WRITE_TOOL_ANNOTATIONS,
    returnsUpstreamContent: true,
    summary: 'Created stock adjustments.',
    upstream: [{ access: 'write', method: 'POST', path: '/inventory-adjustments' }],
    batch: { maxItems: 200, itemLogFields: ['item_id', 'quantity', 'mode', 'location', 'regulation_type'] },
    // Adjusting stock is none of the business functions (src/functions.ts).
    functions: [],
    handler: async (client: UpstreamClient, input: { items: AdjustmentRow[]; book?: boolean }) => createStockAdjustments(client, input),
  }),
  changeTool({ name: 'book_stock_adjustment', title: 'Book Stock Adjustment', description: 'Book a draft stock adjustment, so the stock changes.', method: 'POST', path: '/inventory-adjustments/{id}/book', summary: 'Booked stock adjustment.', segments: { id: 'Adjustment id.' }, functions: [] }),
  listTool({ name: 'list_stock_moves', title: 'List Stock Moves', description: 'Moves of stock between locations in the same warehouse.', path: '/inventory-movements', summary: 'Listed stock moves.', filters: inventoryFilters }),
  changeTool({
    name: 'move_stock',
    title: 'Move Stock',
    description: 'Move stock from one location to another (shelf to shelf, warehouse to warehouse without transport). Booked at once when book is true.',
    method: 'POST',
    path: '/inventory-movements',
    summary: 'Moved stock.',
    body: {
      reason: z.string().trim().min(1).max(255).describe('Why, as it will stand on the move.'),
      description: z.string().trim().max(500).optional(),
      from_location_number: numberSchema.describe('From location number.'),
      to_location_number: numberSchema.describe('To location number.'),
      regulated_at: dateSchema.optional().describe('Date (YYYY-MM-DD): today or up to 31 days back. Default today.'),
      lines: z
        .array(z.strictObject({ item_id: numberSchema.describe('Item number.'), quantity: quantitySchema.positive().describe('Quantity to move.'), ...trackedQuantities }))
        .min(1)
        .max(500)
        .describe('What to move.'),
      book: z.boolean().optional().describe('Book the move at once. Default false: a draft.'),
    },
    toBody: fields => ({ regulated_at: todayInDenmark(), ...fields }),
    before: checkStockDate,
    functions: [],
  }),
  listTool({ name: 'list_stock_counts', title: 'List Stock Count Drafts', description: 'Counted quantities waiting to be booked (stock count drafts).', path: '/inventory/checking-drafts', summary: 'Listed stock counts.' }),
  changeTool({
    name: 'create_stock_count',
    title: 'Create Stock Count',
    description: 'Register counted quantities per item and location as a stock count draft; book it with book_stock_count to set the stock to the count.',
    method: 'POST',
    path: '/inventory/checking-drafts',
    summary: 'Created stock count.',
    body: {
      lines: z
        .array(
          z.strictObject({
            item: numberSchema.describe('Item number.'),
            location: numberSchema.describe('Location number.'),
            quantity: quantitySchema.nonnegative().describe('Counted quantity.'),
            ...trackedQuantities,
          }),
        )
        .min(1)
        .max(500)
        .describe('Counted quantities.'),
    },
    functions: [],
  }),
  changeTool({
    name: 'book_stock_count',
    title: 'Book Stock Count',
    description: 'Book one stock count draft: the stock is set to the counted quantity and the difference is adjusted.',
    method: 'POST',
    path: '/inventory/checking-drafts/{id}/book',
    summary: 'Booked stock count.',
    segments: { id: 'Stock count draft id.' },
    body: { regulated_at: dateSchema.optional().describe('Date of the count (YYYY-MM-DD): today or up to 31 days back. Default today.') },
    toBody: fields => ({ regulated_at: todayInDenmark(), ...fields }),
    before: checkStockDate,
    functions: [],
  }),
  listTool({
    name: 'list_transport_movements',
    title: 'List Transport Movements',
    description: 'Moves of stock between warehouses via transport, with expected arrival.',
    path: '/inventory/internal-movements',
    summary: 'Listed transport movements.',
    filters: {
      itemNumber: filters.number('item_number', 'Item number.'),
      booked: filters.bool('booked', 'Booked.'),
      received: filters.bool('received', 'Received.'),
      dateFrom: filters.date('date_from', 'Date from'),
      dateTo: filters.date('date_to', 'Date to', true),
    },
  }),
  changeTool({
    name: 'create_transport_movement',
    title: 'Create Transport Movement',
    description: 'Send stock from one warehouse to another via a transport location. Book it with book_transport_movement; it is received at the other end with receive_transport_movement.',
    method: 'POST',
    path: '/inventory/internal-movements',
    summary: 'Created transport movement.',
    body: {
      from_location: numberSchema.describe('From location number.'),
      to_location: numberSchema.describe('To location number.'),
      transport_location: numberSchema.describe('Transport location number (the goods are there on the way).'),
      expected_arrival_date: dateSchema.optional().describe('Expected arrival.'),
      reason: z.string().trim().max(255).optional(),
      lines: z
        .array(z.strictObject({ item_number: numberSchema.describe('Item number.'), quantity: quantitySchema.positive().describe('Quantity.') }))
        .min(1)
        .max(500)
        .describe('What to send.'),
    },
    functions: [],
  }),
  changeTool({ name: 'book_transport_movement', title: 'Book Transport Movement', description: 'Book a transport movement: the goods leave the from location.', method: 'POST', path: '/inventory/internal-movements/{id}/book', summary: 'Booked transport movement.', segments: { id: 'Transport movement id.' }, functions: [] }),
  changeTool({ name: 'create_transport_receipt', title: 'Create Transport Receipt', description: 'Create the receipt for a booked transport movement at the destination; receive it with receive_transport_movement.', method: 'POST', path: '/inventory/internal-movements/{id}/create-receipt', summary: 'Created transport receipt.', segments: { id: 'Transport movement id.' }, functions: [] }),
  changeTool({ name: 'receive_transport_movement', title: 'Receive Transport Movement', description: 'Receive a transport movement receipt at the destination: the goods go into stock there.', method: 'POST', path: '/inventory/internal-movement-receipts/{id}/receive', summary: 'Received transport movement.', segments: { id: 'Transport movement receipt id.' }, functions: [] }),
];
