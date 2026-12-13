import { z } from 'zod/v4';
import { draftReads, requireDraft, type DraftCheck } from '../rackbeat/checks.js';
import { dateSchema, documentLine, numberSchema, purchaseHeaderShape } from '../rackbeat/resources.js';
import type { ToolDefinition } from './define.js';
import { createDocumentTool } from './documents.js';
import { changeTool, filters, getTool, listTool, sendMailField, withMail } from './factory.js';
import { DOCUMENT_LINE_TOOLS, RECEIPT_LINE_TOOL, documentCheck, doneWords, whenLinesGiven } from './lines.js';
import { READ_TOOL_ANNOTATIONS, WRITE_TOOL_ANNOTATIONS } from '../rackbeat/annotations.js';
import { NotSentError } from '../rackbeat/checks.js';
import type { UpstreamClient } from '../rackbeat/client.js';
import { checkSupplierInvoice, invoiceCheckShape } from '../rackbeat/invoice-check.js';
import { getIncoming, getReorderSuggestion, incomingShape, reorderSuggestionShape } from '../rackbeat/planning.js';
import { fillPath, unwrap } from '../rackbeat/resources.js';
import { formatUnknownError, nestedFailuresAsStatus } from '../errors.js';
import { errorStatus } from '../batch.js';
import { redactInScope } from '../rackbeat/policy.js';
import { defineTool } from './define.js';

function partial<T extends z.ZodRawShape>(shape: T): { [K in keyof T]: z.ZodOptional<T[K]> } {
  return Object.fromEntries(Object.entries(shape).map(([key, schema]) => [key, (schema as z.ZodType).optional()])) as never;
}

const lines = z.array(documentLine).min(1).max(500).describe('The lines.');

const purchaseOrderBody = {
  supplier_id: numberSchema.describe('Supplier number.'),
  purchase_date: dateSchema.optional().describe('Purchase date. Default today.'),
  preferred_delivery_date: dateSchema.optional().describe('Wanted delivery date.'),
  order_id: numberSchema.optional().describe('Sales order number the purchase is for, when it is bought for one order.'),
  ...purchaseHeaderShape,
  lines,
};

const supplierInvoiceBody = {
  supplier_id: numberSchema.describe('Supplier number.'),
  invoice_number: z.string().trim().min(1).max(100).optional().describe("The supplier's invoice number."),
  invoice_date: dateSchema.optional().describe('Invoice date.'),
  ...purchaseHeaderShape,
  lines,
};

/**
 * The fields an update may change: everything but the supplier. The supplier of a purchase order or supplier invoice
 * is who is to be paid for it (a purchase order becomes a supplier invoice), so no tool changes it on a document that
 * exists; for another supplier, delete the draft and make a new one.
 */
function withoutSupplier<T extends z.ZodRawShape>(shape: T): Omit<T, 'supplier_id'> {
  const { supplier_id: _supplier, ...rest } = shape;
  return rest;
}

const PURCHASE_OPEN = documentCheck('purchase_order');

const PURCHASE_DRAFT: DraftCheck = {
  path: '/purchase-orders/{number}',
  key: 'purchase_order',
  what: 'purchase order',
  instead: 'Cancel it with cancel_purchase_order instead.',
  history: [{ path: '/purchase-orders/{number}/receipts', key: 'purchase_order_receipts' }],
};

// A write tool here with `functions: []` carries out none of the business functions in src/functions.ts: offers,
// orders, shipments, purchases, stock and production changes are none of them. The ones that bill, credit, post or
// create a supplier name theirs.
const SUPPLIER_INVOICE_DRAFT: DraftCheck = {
  path: '/supplier-invoices/{number}',
  key: 'supplier_invoice',
  what: 'supplier invoice',
  instead: 'Make a credit note with create_supplier_credit_note instead.',
};

/** Refuses to change a supplier invoice that is booked: it is in the accounts. When Rackbeat does not say, nothing is changed. */
async function requireUnbookedSupplierInvoice(client: UpstreamClient, input: Record<string, unknown>): Promise<void> {
  const invoice = unwrap(nestedFailuresAsStatus(await client.get(fillPath('/supplier-invoices/{number}', input))), 'supplier_invoice');
  if (typeof invoice.is_booked !== 'boolean') {
    throw new NotSentError('Rackbeat did not say whether the supplier invoice is booked, so it was not changed. Nothing was changed.');
  }
  if (invoice.is_booked) {
    throw new NotSentError('The supplier invoice is booked, so it is not changed. Make a credit note with create_supplier_credit_note instead. Nothing was changed.');
  }
}

/**
 * Creates a goods receipt and, with `receive`, marks it received: Rackbeat has no single endpoint for both (as it has
 * create-shipment-and-ship for an order), so it is two requests. When the receipt number is not in the answer, the
 * receipt stays unmarked and the answer says so.
 */
async function createGoodsReceipt(client: UpstreamClient, input: { number: string; receive?: boolean }): Promise<unknown> {
  const created = nestedFailuresAsStatus((await client.post(fillPath('/purchase-orders/{number}/create-receipt', input), {})) ?? { ok: true });
  if (input.receive !== true) return created;
  const receipt = unwrap(created, 'purchase_order_receipt');
  const receiptNumber = receipt.number;
  if ((typeof receiptNumber !== 'number' && typeof receiptNumber !== 'string') || String(receiptNumber).trim() === '') {
    return {
      ...(created as Record<string, unknown>),
      note: 'The goods receipt was created, but Rackbeat did not give its number, so it was not marked received and stock has not changed. Find it with list_purchase_receipts and mark it with mark_receipt_received.',
    };
  }
  try {
    const received = nestedFailuresAsStatus(
      (await client.post(fillPath('/purchase-orders/receipts/{number}/mark-received', { number: String(receiptNumber) }), {})) ?? { ok: true },
    );
    return { receipt: created, received };
  } catch (error) {
    // The receipt exists now: say so, with its number, rather than "nothing was changed".
    const status = errorStatus(error);
    const refused = status !== undefined && status >= 400 && status < 500 && status !== 408;
    return {
      receipt: created,
      received: refused ? 'failed' : 'unknown',
      // Our error text ends with "Nothing was changed" for a refused write; here the receipt was made before it.
      reason: redactInScope(formatUnknownError(error)).replace(/\s*Nothing was changed\./g, ''),
      note: refused
        ? `Goods receipt ${String(receiptNumber)} was created, but Rackbeat refused to mark it received, so stock has not changed. Do not create another receipt: fix what Rackbeat refused and mark this one with mark_receipt_received.`
        : `Goods receipt ${String(receiptNumber)} was created, but it is not known whether it was marked received. Do not create another receipt: check it with get_purchase_receipt, and mark it with mark_receipt_received only if it is not received.`,
    };
  }
}

export const PURCHASING_TOOLS: ToolDefinition[] = [
  defineTool({
    name: 'rackbeat_get_reorder_suggestion',
    title: 'Get Reorder Suggestion (Rackbeat)',
    description:
      "What to buy from each supplier: the items Rackbeat's reordering report marks to reorder now (and soon, unless includeSoon is false), from the whole report, grouped by default supplier, with a suggested quantity up to the minimum stock and at least the minimum order. Each group has purchaseOrderLines ready for create_purchase_order.",
    inputShape: {
      supplierNumber: numberSchema.optional().describe('Only items with this default supplier.'),
      includeSoon: z.boolean().optional().describe('Also items to reorder soon. Default true.'),
    },
    outputShape: reorderSuggestionShape,
    annotations: READ_TOOL_ANNOTATIONS,
    returnsUpstreamContent: true,
    summary: 'Fetched reorder suggestion.',
    upstream: [{ access: 'read', method: 'GET', path: '/reports/reordering' }],
    functions: [],
    handler: async (client: UpstreamClient, input: { supplierNumber?: string; includeSoon?: boolean }) => getReorderSuggestion(client, input),
  }),
  defineTool({
    name: 'rackbeat_get_incoming_goods',
    title: 'Get Incoming Goods (Rackbeat)',
    description:
      'What is on its way: lines of booked purchase orders not yet fully received, across purchase orders, with the quantity outstanding, the expected date and whether it is late. Earliest first. Narrow by supplier or item.',
    inputShape: {
      supplierNumber: numberSchema.optional().describe('Only purchase orders to this supplier.'),
      itemNumber: numberSchema.optional().describe('Only this item.'),
    },
    outputShape: incomingShape,
    annotations: READ_TOOL_ANNOTATIONS,
    returnsUpstreamContent: true,
    summary: 'Fetched incoming goods.',
    upstream: [
      { access: 'read', method: 'GET', path: '/purchase-orders' },
      { access: 'read', method: 'GET', path: '/purchase-orders/{number}/lines' },
    ],
    functions: [],
    handler: async (client: UpstreamClient, input: { supplierNumber?: string; itemNumber?: string }) => getIncoming(client, input),
  }),
  listTool({
    name: 'list_purchase_orders',
    title: 'List Purchase Orders',
    description: 'List or search purchase orders. isReadyForReceiving gives what is on its way; isReceived false what has not fully arrived.',
    path: '/purchase-orders',
    summary: 'Listed purchase orders.',
    filters: {
      search: filters.search,
      supplierNumber: filters.number('supplier_number', 'Supplier number.'),
      hasItem: filters.number('has_item', 'Only purchase orders with this item number on a line.'),
      isBooked: filters.bool('is_booked', 'Booked (true) or drafts (false).'),
      isApproved: filters.bool('is_approved', 'Approved.'),
      isReceived: filters.bool('is_received', 'Fully received.'),
      isReadyForReceiving: filters.bool('is_ready_for_receiving', 'Ready to be received.'),
      purchaseDateFrom: filters.date('purchase_date_from', 'Purchase date from'),
      purchaseDateTo: filters.date('purchase_date_to', 'Purchase date to', true),
      deliveryDateFrom: filters.date('purchase_delivery_date_from', 'Delivery date from'),
      deliveryDateTo: filters.date('purchase_delivery_date_to', 'Delivery date to', true),
      updatedFrom: filters.updatedFrom,
    },
  }),
  getTool({ name: 'get_purchase_order', title: 'Get Purchase Order', description: 'One purchase order with lines, quantities received and totals.', path: '/purchase-orders/{number}', summary: 'Fetched purchase order.', segments: { number: 'Purchase order number.' } }),
  listTool({ name: 'list_unreceived_lines', title: 'List Unreceived Lines', description: 'The lines of one purchase order that have not been received yet.', path: '/purchase-orders/{number}/not-received', summary: 'Listed unreceived lines.', segments: { number: 'Purchase order number.' } }),
  createDocumentTool({
    name: 'create_purchase_order',
    title: 'Create Purchase Order',
    description: 'Create a purchase order to a supplier.',
    path: '/purchase-orders',
    draftPath: '/purchase-orders/drafts',
    body: purchaseOrderBody,
    summary: 'Created purchase order.',
    functions: [],
  }),
  changeTool({
    name: 'update_purchase_order',
    title: 'Update Purchase Order',
    description: `Change a purchase order: dates, references, note. Only the fields given are changed. The supplier is never changed: for another supplier, delete the draft and make a new purchase order. lines, when given, replaces ALL lines of the purchase order (for one line use update_purchase_order_line or remove_purchase_order_line); refused then when the purchase order is ${doneWords(PURCHASE_OPEN)}, or Rackbeat does not say.`,
    method: 'PUT',
    path: '/purchase-orders/{number}',
    summary: 'Updated purchase order.',
    segments: { number: 'Purchase order number.' },
    body: {
      ...partial(withoutSupplier(purchaseOrderBody)),
      lines: lines
        .optional()
        .describe(
          `Replaces ALL lines of the purchase order: lines left out are removed. To change or remove one line use update_purchase_order_line or remove_purchase_order_line. Refused when the purchase order is ${doneWords(PURCHASE_OPEN)}, or Rackbeat does not say.`,
        ),
    },
    ...whenLinesGiven(PURCHASE_OPEN),
    functions: [],
  }),
  ...DOCUMENT_LINE_TOOLS.filter(tool => tool.name.endsWith('_purchase_order_line')),
  changeTool({ name: 'book_purchase_order', title: 'Book Purchase Order', description: 'Book a draft purchase order, so it counts as on its way.', method: 'POST', path: '/purchase-orders/{number}/book', summary: 'Booked purchase order.', segments: { number: 'Purchase order number.' }, body: { sendMail: sendMailField }, toBody: withMail, functions: [] }),
  changeTool({ name: 'send_purchase_order', title: 'Send Purchase Order', description: "E-mail the purchase order to the supplier's e-mail address.", method: 'POST', path: '/purchase-orders/{number}/send-mail', summary: 'Sent purchase order.', segments: { number: 'Purchase order number.' }, functions: [] }),
  changeTool({ name: 'approve_purchase_order', title: 'Approve Purchase Order', description: 'Approve a purchase order, where purchases are approved in Rackbeat before they are sent.', method: 'POST', path: '/purchase-orders/{number}/approve', summary: 'Approved purchase order.', segments: { number: 'Purchase order number.' }, functions: [] }),
  changeTool({ name: 'reopen_purchase_order', title: 'Reopen Purchase Order', description: 'Reopen a booked purchase order so it can be changed.', method: 'POST', path: '/purchase-orders/{number}/reopen', summary: 'Reopened purchase order.', segments: { number: 'Purchase order number.' }, functions: [] }),
  changeTool({ name: 'cancel_purchase_order', title: 'Cancel Purchase Order', description: 'Cancel a purchase order; it stays in Rackbeat as cancelled.', method: 'POST', path: '/purchase-orders/{number}/cancel', summary: 'Cancelled purchase order.', segments: { number: 'Purchase order number.' }, destructive: true, functions: [] }),
  defineTool({
    name: 'rackbeat_create_goods_receipt',
    title: 'Create Goods Receipt (Rackbeat)',
    description:
      'Create a goods receipt for what has not been received on a purchase order. Stock does not change until the receipt is marked received: give receive true to mark it received in the same call (all of it, on the locations of the lines), as ship_order does for an order. For a part delivery, another location or batches, leave receive out, change its lines with update_receipt_line, then mark it received with mark_receipt_received.',
    inputShape: {
      number: numberSchema.describe('Purchase order number.'),
      receive: z.boolean().optional().describe('Also mark the receipt received, so the goods go into stock now. Default false.'),
    },
    annotations: WRITE_TOOL_ANNOTATIONS,
    returnsUpstreamContent: true,
    summary: 'Created goods receipt.',
    upstream: [
      { access: 'write', method: 'POST', path: '/purchase-orders/{number}/create-receipt' },
      { access: 'write', method: 'POST', path: '/purchase-orders/receipts/{number}/mark-received' },
    ],
    // Receiving goods is none of the business functions in src/functions.ts.
    functions: [],
    handler: async (client: UpstreamClient, input: { number: string; receive?: boolean }) => createGoodsReceipt(client, input),
  }),
  listTool({
    name: 'list_purchase_receipts',
    title: 'List Goods Receipts',
    description: 'List goods receipts: what has arrived and what is waiting to be received.',
    path: '/purchase-order-receipts',
    summary: 'Listed goods receipts.',
    filters: {
      search: filters.search,
      isReceived: filters.bool('is_received', 'Received.'),
      supplierNumber: filters.number('supplier_number', 'Supplier number.'),
      purchaseOrderNumber: filters.number('purchase_order_number', 'Purchase order number.'),
      hasItem: filters.number('has_item', 'Item number.'),
      location: filters.number('location', 'Location number.'),
    },
  }),
  getTool({ name: 'get_purchase_receipt', title: 'Get Goods Receipt', description: 'One goods receipt with its lines.', path: '/purchase-orders/receipts/{number}', summary: 'Fetched goods receipt.', segments: { number: 'Receipt number.' } }),
  RECEIPT_LINE_TOOL,
  changeTool({ name: 'mark_receipt_received', title: 'Mark Goods Receipt Received', description: 'Mark a goods receipt as received, so the goods go into stock.', method: 'POST', path: '/purchase-orders/receipts/{number}/mark-received', summary: 'Marked received.', segments: { number: 'Receipt number.' }, functions: [] }),
  changeTool({
    name: 'delete_purchase_order',
    title: 'Delete Purchase Order',
    description: 'Delete a purchase order that is still a draft. A booked purchase order is not deleted: cancel it instead.',
    method: 'DELETE',
    path: '/purchase-orders/{number}',
    summary: 'Deleted purchase order.',
    segments: { number: 'Purchase order number.' },
    destructive: true,
    extraUpstream: draftReads(PURCHASE_DRAFT),
    before: requireDraft(PURCHASE_DRAFT),
    functions: [],
  }),

  // Supplier invoices
  listTool({
    name: 'list_supplier_invoices',
    title: 'List Supplier Invoices',
    description: 'List or search supplier invoices. Drafts have isBooked false.',
    path: '/supplier-invoices',
    summary: 'Listed supplier invoices.',
    filters: {
      search: filters.search,
      supplierNumber: filters.number('supplier_number', 'Supplier number.'),
      purchaseOrderNumber: filters.number('purchase_order_number', 'Purchase order number.'),
      isBooked: filters.bool('is_booked', 'Booked (true) or drafts (false).'),
      isCreditNote: filters.bool('is_creditnote', 'Credit notes.'),
      invoiceDateFrom: filters.date('invoice_date_from', 'Invoice date from'),
      invoiceDateTo: filters.date('invoice_date_to', 'Invoice date to', true),
      updatedFrom: filters.updatedFrom,
    },
  }),
  getTool({ name: 'get_supplier_invoice', title: 'Get Supplier Invoice', description: 'One supplier invoice with lines and totals.', path: '/supplier-invoices/{number}', summary: 'Fetched supplier invoice.', segments: { number: 'Supplier invoice number.' } }),
  createDocumentTool({
    name: 'create_supplier_invoice',
    title: 'Create Supplier Invoice',
    description: 'Register a supplier invoice in Rackbeat (cost prices of the goods).',
    path: '/supplier-invoices',
    draftPath: '/supplier-invoices/drafts',
    body: supplierInvoiceBody,
    summary: 'Created supplier invoice.',
    functions: ['ledger.post'],
  }),
  changeTool({
    name: 'create_supplier_invoice_from_purchase_order',
    title: 'Create Supplier Invoice from Purchase Order',
    description: 'Turn a purchase order into a draft supplier invoice, with its lines and prices.',
    method: 'POST',
    path: '/purchase-orders/{number}/convert-to-invoice',
    summary: 'Created supplier invoice.',
    segments: { number: 'Purchase order number.' },
    functions: [],
  }),
  changeTool({
    name: 'update_supplier_invoice',
    title: 'Update Supplier Invoice',
    description:
      "Change a supplier invoice that is not booked: the supplier's invoice number, date, references, note, lines. Only the fields given are changed; lines, when given, replaces ALL lines. The supplier is never changed: for another supplier, delete the draft with delete_supplier_invoice and make a new one.",
    method: 'PUT',
    path: '/supplier-invoices/{number}',
    summary: 'Updated supplier invoice.',
    segments: { number: 'Supplier invoice number.' },
    body: partial(withoutSupplier(supplierInvoiceBody)),
    extraUpstream: [{ access: 'read', method: 'GET', path: '/supplier-invoices/{number}' }],
    before: requireUnbookedSupplierInvoice,
    // Changing a draft invoice posts nothing; booking it does (book_supplier_invoice).
    functions: [],
  }),
  changeTool({
    name: 'delete_supplier_invoice',
    title: 'Delete Supplier Invoice',
    description: 'Delete a supplier invoice that is still a draft and has never been booked. A booked invoice is not deleted: make a credit note instead.',
    method: 'DELETE',
    path: '/supplier-invoices/{number}',
    summary: 'Deleted supplier invoice.',
    segments: { number: 'Supplier invoice number.' },
    destructive: true,
    extraUpstream: draftReads(SUPPLIER_INVOICE_DRAFT),
    before: requireDraft(SUPPLIER_INVOICE_DRAFT),
    functions: [],
  }),
  changeTool({
    name: 'create_supplier_credit_note',
    title: 'Create Supplier Credit Note',
    description: "Create a credit note for a booked supplier invoice, as a draft to check, change and book with book_supplier_invoice. For goods returned or a price the supplier has credited.",
    method: 'POST',
    path: '/supplier-invoices/{number}/create-creditnote',
    summary: 'Created supplier credit note.',
    segments: { number: 'Supplier invoice number.' },
    functions: ['credit_note.issue'],
  }),
  defineTool({
    name: 'rackbeat_check_supplier_invoice',
    title: 'Check Supplier Invoice (Rackbeat)',
    description:
      'Invoice control: compare a supplier invoice with its purchase order, item by item: quantity invoiced against ordered and received, and the net unit price against the purchase order. Each line says what does not match (not on the purchase order, more than ordered, more than received, another price). Run it before book_supplier_invoice.',
    inputShape: { number: numberSchema.describe('Supplier invoice number.') },
    outputShape: invoiceCheckShape,
    annotations: READ_TOOL_ANNOTATIONS,
    returnsUpstreamContent: true,
    summary: 'Checked supplier invoice.',
    upstream: [
      { access: 'read', method: 'GET', path: '/supplier-invoices/{number}' },
      { access: 'read', method: 'GET', path: '/supplier-invoices/{number}/lines' },
      { access: 'read', method: 'GET', path: '/purchase-orders/{number}/lines' },
    ],
    functions: [],
    handler: async (client: UpstreamClient, input: { number: string }) => checkSupplierInvoice(client, input),
  }),
  changeTool({
    name: 'book_supplier_invoice',
    title: 'Book Supplier Invoice',
    description: 'Book a draft supplier invoice or credit note: it updates cost prices and goes on to the accounting system Rackbeat is connected to. It does not pay it. Check it first with check_supplier_invoice.',
    method: 'POST',
    path: '/supplier-invoices/{number}/book',
    summary: 'Booked supplier invoice.',
    segments: { number: 'Supplier invoice number.' },
    // Books invoices and credit notes alike, and passes them on to the accounting system.
    functions: ['ledger.post', 'credit_note.issue'],
  }),
];
