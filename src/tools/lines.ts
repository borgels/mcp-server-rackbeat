import { z } from 'zod/v4';
import { DESTRUCTIVE_TOOL_ANNOTATIONS, WRITE_TOOL_ANNOTATIONS } from '../rackbeat/annotations.js';
import { NotSentError } from '../rackbeat/checks.js';
import type { UpstreamClient } from '../rackbeat/client.js';
import { nestedFailuresAsStatus } from '../errors.js';
import { defined, documentLine, fillPath, numberSchema, unwrap } from '../rackbeat/resources.js';
import { defineTool, type ToolDefinition, type UpstreamOperation } from './define.js';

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

interface LineToolSpec extends OpenCheck {
  name: string;
  title: string;
  description: string;
  summary: string;
  /** Path of the line. */
  linePath: string;
  /** PUT changes the line (default), DELETE removes it. */
  method?: 'PUT' | 'DELETE';
  /** The key Rackbeat wraps the line in, in its answer. */
  lineKey: string;
  segments: Record<string, string>;
  body?: z.ZodRawShape;
}

/** A document whose lines are history once it is done. */
export interface OpenCheck {
  /** GET path of the document. */
  documentPath: string;
  /** The key Rackbeat wraps the document in. */
  documentKey: string;
  /** The flags that say the document is done (received, shipped, booked); each must be false. */
  doneFlags: string[];
  /** What the document is, for the refusal. */
  what: string;
  /** What the refusal says to do instead. */
  instead?: string;
}

/**
 * Refuses when the document is done (received, shipped, invoiced, booked, cancelled): its lines are then history.
 * When Rackbeat does not say, nothing is changed.
 */
export function requireOpen(spec: OpenCheck) {
  return async (client: UpstreamClient, input: Record<string, unknown>): Promise<void> => {
    const document = unwrap(nestedFailuresAsStatus(await client.get(fillPath(spec.documentPath, input))), spec.documentKey);
    for (const flag of spec.doneFlags) {
      const done = document[flag];
      if (typeof done !== 'boolean') {
        throw new NotSentError(`Rackbeat did not say whether the ${spec.what} is done (${flag}), so its lines were not changed. Nothing was changed.`);
      }
      if (done) {
        throw new NotSentError(`The ${spec.what} is done (${flag}), so its lines are no longer changed.${spec.instead ? ` ${spec.instead}` : ''} Nothing was changed.`);
      }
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
    inputShape: { ...segmentShape, ...(spec.body ?? {}) },
    annotations: spec.method === 'DELETE' ? DESTRUCTIVE_TOOL_ANNOTATIONS : WRITE_TOOL_ANNOTATIONS,
    returnsUpstreamContent: true,
    summary: spec.summary,
    upstream: [
      { access: 'read', method: 'GET', path: spec.documentPath },
      { access: 'write', method: spec.method ?? 'PUT', path: spec.linePath },
    ],
    // Changing a line of a document that is not done is none of the business functions in src/functions.ts.
    functions: [],
    handler: async (client: UpstreamClient, input: Record<string, unknown>) => {
      if (spec.method === 'DELETE') {
        await requireOpen(spec)(client, input);
        return nestedFailuresAsStatus((await client.delete(fillPath(spec.linePath, input))) ?? { ok: true });
      }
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
  doneFlags: ['is_received'],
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
  doneFlags: ['is_shipped'],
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

/** The fields of one document line that can be changed: those of a new line, each optional. */
const lineChange = Object.fromEntries(
  Object.entries(documentLine.shape).map(([key, schema]) => [key, (schema as z.ZodType).optional()]),
) as z.ZodRawShape;

export interface DocumentLines {
  /** Tool name part: order, purchase_order, customer_invoice. */
  name: string;
  title: string;
  what: string;
  documentPath: string;
  documentKey: string;
  lineKey: string;
  doneFlags: string[];
  getTool: string;
  instead: string;
}

export const DOCUMENTS: DocumentLines[] = [
  { name: 'order', title: 'Order', what: 'order', documentPath: '/orders/{number}', documentKey: 'order', lineKey: 'order_line', doneFlags: ['is_shipped', 'is_invoiced', 'is_cancelled', 'is_archived'], getTool: 'get_order', instead: 'Ship or credit the difference instead.' },
  { name: 'purchase_order', title: 'Purchase Order', what: 'purchase order', documentPath: '/purchase-orders/{number}', documentKey: 'purchase_order', lineKey: 'purchase_order_line', doneFlags: ['is_received', 'is_invoiced', 'is_cancelled'], getTool: 'get_purchase_order', instead: 'Make a new purchase order for the difference instead.' },
  { name: 'customer_invoice', title: 'Customer Invoice', what: 'customer invoice', documentPath: '/customer-invoices/{number}', documentKey: 'customer_invoice', lineKey: 'customer_invoice_line', doneFlags: ['is_booked'], getTool: 'get_customer_invoice', instead: 'Make a credit note instead.' },
];

const linePathOf = (document: DocumentLines) => `${document.documentPath}/lines/{lineId}`;

/** Change or remove one line of an order, purchase order or customer invoice that is not done, without resending all lines. */
export const DOCUMENT_LINE_TOOLS: ToolDefinition[] = DOCUMENTS.flatMap(document => [
  lineTool({
    name: `update_${document.name}_line`,
    title: `Change ${document.title} Line`,
    description: `Change one line of a ${document.what}: quantity, price, discount, text, location, unit. Only the fields given are changed; the other lines stay. Line ids are in ${document.getTool}. Not when the ${document.what} is ${document.doneFlags.map(flag => flag.replace(/^is_/, '')).join(', ')}.`,
    summary: `Changed ${document.what} line.`,
    documentPath: document.documentPath,
    documentKey: document.documentKey,
    doneFlags: document.doneFlags,
    what: document.what,
    linePath: linePathOf(document),
    lineKey: document.lineKey,
    segments: { number: `${document.title} number.`, lineId: `Id of the line on the ${document.what}.` },
    body: lineChange,
    instead: document.instead,
  }),
  lineTool({
    name: `remove_${document.name}_line`,
    title: `Remove ${document.title} Line`,
    description: `Remove one line from a ${document.what}; the other lines stay. Line ids are in ${document.getTool}. Not when the ${document.what} is ${document.doneFlags.map(flag => flag.replace(/^is_/, '')).join(', ')}.`,
    summary: `Removed ${document.what} line.`,
    documentPath: document.documentPath,
    documentKey: document.documentKey,
    doneFlags: document.doneFlags,
    what: document.what,
    linePath: linePathOf(document),
    lineKey: document.lineKey,
    segments: { number: `${document.title} number.`, lineId: `Id of the line on the ${document.what}.` },
    method: 'DELETE',
    instead: document.instead,
  }),
]);

/** The open check of an order, purchase order or customer invoice, as the line tools use it. */
export function documentCheck(name: 'order' | 'purchase_order' | 'customer_invoice'): OpenCheck {
  const document = DOCUMENTS.find(entry => entry.name === name);
  if (!document) throw new Error(`No document ${name}`);
  return document;
}

/**
 * For update_order and the like, where `lines` replaces every line of the document: when `lines` is given, the
 * document must not be done, as for the line tools. A change of the header alone is not checked here.
 */
export function whenLinesGiven(check: OpenCheck): {
  extraUpstream: UpstreamOperation[];
  before: (client: UpstreamClient, input: Record<string, unknown>) => Promise<void>;
} {
  const open = requireOpen(check);
  return {
    extraUpstream: [{ access: 'read', method: 'GET', path: check.documentPath }],
    before: async (client, input) => {
      if (input.lines !== undefined) await open(client, input);
    },
  };
}

/** The words for the refusal in a description: "shipped, invoiced, cancelled". */
export const doneWords = (check: OpenCheck): string => check.doneFlags.map(flag => flag.replace(/^is_/, '')).join(', ');
