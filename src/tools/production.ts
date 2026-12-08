import { z } from 'zod/v4';
import { dateSchema, numberSchema, quantitySchema } from '../rackbeat/resources.js';
import type { ToolDefinition } from './define.js';
import { changeTool, filters, getTool, listTool } from './factory.js';

const registrationLot = z.strictObject({
  po_lot_id: numberSchema.describe("Id of the production order's bill of materials line (from get_production_order)."),
  quantity: quantitySchema.describe('Quantity produced.'),
  location: numberSchema.optional().describe('Location the produced items go to.'),
  production_date: dateSchema.optional().describe('Production date. Default today.'),
  batches: z
    .array(z.strictObject({ number: z.string().trim().min(1).max(25), quantity: quantitySchema }))
    .max(100)
    .optional()
    .describe('Batches of the produced item, for items with batch control.'),
  serial_numbers: z
    .array(z.strictObject({ number: z.string().trim().min(1).max(25) }))
    .max(500)
    .optional()
    .describe('Serial numbers of the produced items, for items with serial numbers.'),
});

// A write tool here with `functions: []` carries out none of the business functions in src/functions.ts: offers,
// orders, shipments, purchases, stock and production changes are none of them. The ones that bill, credit, post or
// create a supplier name theirs.
export const PRODUCTION_TOOLS: ToolDefinition[] = [
  listTool({
    name: 'list_production_orders',
    title: 'List Production Orders',
    description: 'List or search production orders.',
    path: '/production-orders',
    summary: 'Listed production orders.',
    filters: {
      search: filters.search,
      isStarted: filters.bool('is_started', 'Started.'),
      isFinished: filters.bool('is_finished', 'Finished.'),
      isCancelled: filters.bool('is_cancelled', 'Cancelled.'),
    },
  }),
  getTool({ name: 'get_production_order', title: 'Get Production Order', description: 'One production order with what is produced, the components and what is registered.', path: '/production-orders/{number}', summary: 'Fetched production order.', segments: { number: 'Production order number.' } }),
  listTool({ name: 'list_missing_components', title: 'List Missing Components', description: 'Components missing in stock for one production order.', path: '/production-orders/{number}/missing-products', summary: 'Listed missing components.', segments: { number: 'Production order number.' } }),
  changeTool({
    name: 'create_production_order',
    title: 'Create Production Order',
    description: 'Create a production order for one or more bills of materials.',
    method: 'POST',
    path: '/production-orders',
    summary: 'Created production order.',
    body: {
      lots: z
        .array(z.strictObject({ lot_id: numberSchema.describe('Bill of materials number.'), quantity: quantitySchema.describe('Quantity to produce.') }))
        .min(1)
        .max(100)
        .describe('What to produce.'),
      start_date: dateSchema.optional().describe('Start date.'),
      expected_finished_at: dateSchema.optional().describe('Expected finish date.'),
      order_id: numberSchema.optional().describe('Sales order number it is produced for.'),
      customer_id: numberSchema.optional().describe('Customer number it is produced for.'),
      employee_id: numberSchema.optional().describe('Employee number responsible.'),
      note: z.string().trim().max(800).optional(),
    },
    functions: [],
  }),
  changeTool({ name: 'start_production_order', title: 'Start Production Order', description: 'Start a production order.', method: 'POST', path: '/production-orders/{number}/start', summary: 'Started production order.', segments: { number: 'Production order number.' }, functions: [] }),
  changeTool({
    name: 'register_production',
    title: 'Register Production',
    description: 'Register what has been produced on a production order: the produced items go into stock and the components are drawn.',
    method: 'POST',
    path: '/production-orders/{number}/registrations',
    summary: 'Registered production.',
    segments: { number: 'Production order number.' },
    body: { lots: z.array(registrationLot).min(1).max(100).describe('What was produced, per bill of materials line.') },
    // Rackbeat asks for the batches and serial numbers of each component line too; none are given here, so the
    // components are drawn as Rackbeat sets them up.
    toBody: ({ lots }) => ({
      lots: (lots as Array<Record<string, unknown>>).map(lot => ({ line_batches: [], line_serial_numbers: [], ...lot })),
    }),
    functions: [],
  }),
  changeTool({ name: 'reopen_production_order', title: 'Reopen Production Order', description: 'Reopen a finished production order.', method: 'POST', path: '/production-orders/{number}/reopen', summary: 'Reopened production order.', segments: { number: 'Production order number.' }, functions: [] }),
  changeTool({ name: 'cancel_production_order', title: 'Cancel Production Order', description: 'Cancel a production order; it stays in Rackbeat as cancelled.', method: 'POST', path: '/production-orders/{number}/cancel', summary: 'Cancelled production order.', segments: { number: 'Production order number.' }, destructive: true, functions: [] }),
];
