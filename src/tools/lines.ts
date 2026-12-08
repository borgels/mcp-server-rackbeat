import { z } from 'zod/v4';
import { WRITE_TOOL_ANNOTATIONS } from '../rackbeat/annotations.js';
import { NotSentError } from '../rackbeat/checks.js';
import type { UpstreamClient } from '../rackbeat/client.js';
import { nestedFailuresAsStatus } from '../errors.js';
import { defined, fillPath, numberSchema, unwrap } from '../rackbeat/resources.js';
import { defineTool, type ToolDefinition } from './define.js';

/**
 * Changing one line of a goods receipt or a shipment before it is marked: receive or pick part of a line, on another
 * location, or in batches. The rest of a purchase order line that is not received stays on the purchase order for a
 * later receipt; the rest of an order line that is not shipped stays on the order.
 */

/** A batch on a line: its number and the quantity in it (Rackbeat's `batches`). */
const batchesSchema = z
  .array(
    z.strictObject({
      number: z.string().trim().min(1).max(25).describe('Batch number (1 to 25 characters).'),
      quantity: z.number().finite().positive().lte(1e12).describe('Quantity in this batch.'),
    }),
  )
  .min(1)
  .max(100)
  .optional()
  .describe('For an item with batch control: the batches and the quantity of each; together they make the quantity of the line.');

const lineQuantity = z.number().finite().nonnegative().lte(1e12);

interface LineToolSpec {
  name: string;
  title: string;
  description: string;
  summary: string;
  /** GET path of the document the line is on. */
  documentPath: string;
  /** The key Rackbeat wraps the document in. */
  documentKey: string;
  /** The flag that says the document is done (received, shipped). */
  doneFlag: string;
  /** What the document is, for the refusal. */
  what: string;
  /** PUT path of the line. */
  linePath: string;
  /** The key Rackbeat wraps the line in, in its answer. */
  lineKey: string;
  segments: Record<string, string>;
  body: z.ZodRawShape;
}

/**
 * Refuses when the document is already marked received or shipped: its lines are then history. When Rackbeat does
 * not say, nothing is changed.
 */
function requireOpen(spec: LineToolSpec) {
  return async (client: UpstreamClient, input: Record<string, unknown>): Promise<void> => {
    const document = unwrap(nestedFailuresAsStatus(await client.get(fillPath(spec.documentPath, input))), spec.documentKey);
    const done = document[spec.doneFlag];
    if (typeof done !== 'boolean') {
      throw new NotSentError(`Rackbeat did not say whether the ${spec.what} is already marked, so the line was not changed. Nothing was changed.`);
    }
    if (done) {
      throw new NotSentError(`The ${spec.what} is already marked, so its lines are no longer changed. Nothing was changed.`);
    }
  };
}

function lineTool(spec: LineToolSpec): ToolDefinition {
  const segmentShape = Object.fromEntries(Object.entries(spec.segments).map(([name, describe]) => [name, numberSchema.describe(describe)]));
  const segments = Object.keys(spec.segments);
  return defineTool({
    name: `rackbeat_${spec.name}`,
    title: `${spec.title} (Rackbeat)`,
    description: spec.description,
    inputShape: { ...segmentShape, ...spec.body },
    annotations: WRITE_TOOL_ANNOTATIONS,
    returnsUpstreamContent: true,
    summary: spec.summary,
    upstream: [
      { access: 'read', method: 'GET', path: spec.documentPath },
      { access: 'write', method: 'PUT', path: spec.linePath },
    ],
    // Receiving and picking are none of the business functions in src/functions.ts.
    functions: [],
    handler: async (client: UpstreamClient, input: Record<string, unknown>) => {
      const fields = defined(Object.fromEntries(Object.entries(input).filter(([key]) => !segments.includes(key))));
      if (Object.keys(fields).length === 0) {
        throw new NotSentError('Give at least one thing to change on the line. Nothing was changed.');
      }
      await requireOpen(spec)(client, input);
      const answer = nestedFailuresAsStatus((await client.put(fillPath(spec.linePath, input), fields)) ?? { ok: true });
      // Rackbeat's reference does not list every field it takes on a line; say so when the quantity did not change.
      const line = unwrap(answer, spec.lineKey);
      const asked = fields.quantity;
      const kept = Number(line.quantity);
      if (typeof asked === 'number' && line.quantity !== undefined && Number.isFinite(kept) && kept !== asked) {
        return {
          ...(answer as Record<string, unknown>),
          note: `Rackbeat kept the quantity of the line at ${kept}, not ${asked}. Check the line before it is marked.`,
        };
      }
      return answer;
    },
  });
}

export const RECEIPT_LINE_TOOL = lineTool({
  name: 'update_receipt_line',
  title: 'Change Goods Receipt Line',
  description:
    'Change one line of a goods receipt before it is marked received: the quantity received now (less than ordered for a part delivery; the rest stays on the purchase order), the location it goes to, and the batches. Line ids are in get_purchase_receipt. Then mark the receipt received with mark_receipt_received.',
  summary: 'Changed goods receipt line.',
  documentPath: '/purchase-orders/receipts/{number}',
  documentKey: 'purchase_order_receipt',
  doneFlag: 'is_received',
  what: 'goods receipt',
  linePath: '/purchase-orders/receipts/{number}/lines/{lineId}',
  lineKey: 'purchase_order_receipt_line',
  segments: { number: 'Receipt number.', lineId: 'Id of the line on the receipt.' },
  body: {
    quantity: lineQuantity.optional().describe('Quantity received now, in the unit of the line; at most what is still to be received.'),
    location_id: numberSchema.optional().describe('Location number the goods are put on.'),
    batches: batchesSchema,
  },
});

export const SHIPMENT_LINE_TOOL = lineTool({
  name: 'update_shipment_line',
  title: 'Change Shipment Line',
  description:
    'Change one line of a shipment before it is marked shipped: the quantity picked and shipped now (less than ordered for a part delivery; the rest stays on the order), the location it is taken from, the batches, and whether the line is picked. Line ids are in get_shipment. Then mark the shipment shipped with mark_shipment_shipped.',
  summary: 'Changed shipment line.',
  documentPath: '/orders/shipments/{id}',
  documentKey: 'order_shipment',
  doneFlag: 'is_shipped',
  what: 'shipment',
  linePath: '/orders/shipments/{id}/lines/{lineId}',
  lineKey: 'order_shipment_line',
  segments: { id: 'Shipment id.', lineId: 'Id of the line on the shipment.' },
  body: {
    quantity: lineQuantity.optional().describe('Quantity shipped now, in the unit of the line; at most what is on the order line.'),
    location_id: numberSchema.optional().describe('Location number the goods are taken from.'),
    batches: batchesSchema,
    picked: z.boolean().optional().describe('Mark the line picked (true) or not picked (false).'),
  },
});
