import { z } from 'zod/v4';
import { rowWrite, runBatch, type BatchOutcome } from '../batch.js';
import { formatUnknownError, nestedFailuresAsStatus } from '../errors.js';
import type { UpstreamClient } from './client.js';
import { redactInScope } from './policy.js';
import { dateSchema, defined, fillPath, numberSchema, quantitySchema } from './resources.js';

/**
 * Changes in batch for everyday work (src/batch.ts). Rackbeat has no batch endpoint for these, so each row is its own
 * request, a few at a time.
 */

const describeError = (error: unknown): string => redactInScope(formatUnknownError(error));

/** One row of rackbeat_set_product_prices. */
export const productPriceRow = z.strictObject({
  number: numberSchema.describe('Product number.'),
  sales_price: quantitySchema.optional().describe('New sales price excluding VAT, in the account currency.'),
  recommended_cost_price: quantitySchema.optional().describe('New recommended cost price, in the account currency.'),
  min_stock: quantitySchema.optional().describe('New minimum stock.'),
  min_order: quantitySchema.optional().describe('New minimum order quantity.'),
});

export type ProductPriceRow = z.infer<typeof productPriceRow>;

export async function setProductPrices(client: UpstreamClient, input: { items: ProductPriceRow[] }): Promise<BatchOutcome> {
  return runBatch(input.items, {
    check: (row, index) => {
      if (input.items.findIndex(other => other.number === row.number) !== index) return 'the same product as an earlier row';
      const { number: _number, ...change } = row;
      return Object.values(change).every(value => value === undefined) ? 'nothing to change on the row' : undefined;
    },
    sendOne: row => {
      const { number, ...change } = row;
      return rowWrite(client.put(fillPath('/products/{number}', { number }), defined(change))).then(answer => nestedFailuresAsStatus(answer));
    },
    describeError,
  });
}

/** One row of rackbeat_create_stock_adjustments. */
export const adjustmentRow = z.strictObject({
  item_id: numberSchema.describe('Item number.'),
  quantity: quantitySchema.describe('With mode "add": the quantity to add (negative to remove). With mode "set": the counted quantity the stock on the location is set to.'),
  mode: z
    .enum(['add', 'set'])
    .default('add')
    .describe('"add" adds or removes the quantity; "set" sets the stock on the location to the quantity, and Rackbeat adjusts the difference.'),
  location: numberSchema.describe('Location number (list_settings kind locations).'),
  reason: z.string().trim().min(1).max(255).describe('Why, as it will stand on the adjustment, e.g. "Damaged in the warehouse".'),
  description: z.string().trim().max(500).optional().describe('Longer description.'),
  regulation_type: numberSchema.optional().describe('Adjustment category number (list_settings kind adjustment_categories).'),
  regulated_at: dateSchema.optional().describe('Date of the adjustment (YYYY-MM-DD), today or earlier. Default today.'),
  batches: z
    .array(z.strictObject({ number: z.string().trim().min(1).max(25), quantity: quantitySchema }))
    .max(100)
    .optional()
    .describe('Batch numbers and quantities, for items with batch control.'),
  serial_numbers: z.array(z.strictObject({ number: z.string().trim().min(1).max(25) })).max(500).optional().describe('Serial numbers, for items with serial numbers.'),
});

export type AdjustmentRow = z.infer<typeof adjustmentRow>;

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function createStockAdjustments(
  client: UpstreamClient,
  input: { items: AdjustmentRow[]; book?: boolean },
): Promise<BatchOutcome> {
  return runBatch(input.items, {
    check: (row, index) => {
      const first = input.items.findIndex(other => other.mode === 'set' && other.item_id === row.item_id && other.location === row.location);
      if (row.mode === 'set' && first !== index) return 'sets the same item on the same location as an earlier row';
      if (row.mode === 'add' && row.quantity === 0) return 'a quantity of 0 changes nothing';
      if (row.mode === 'set' && row.quantity < 0) return 'a counted quantity cannot be negative';
      if (row.regulated_at !== undefined && row.regulated_at > today()) return 'the date is in the future';
      return undefined;
    },
    sendOne: row => {
      const { mode, regulated_at, ...rest } = row;
      const body = defined({
        ...rest,
        adjustment_type: 'quantity',
        regulate_diff: mode === 'set',
        regulated_at: regulated_at ?? today(),
        book: input.book === true,
      });
      return rowWrite(client.post('/inventory-adjustments', body)).then(answer => nestedFailuresAsStatus(answer));
    },
    describeError,
  });
}
