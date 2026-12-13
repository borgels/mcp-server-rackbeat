import { z } from 'zod/v4';
import { draftReads, requireDraft, type DraftCheck } from '../rackbeat/checks.js';
import { dateSchema, documentLine, numberSchema, salesHeaderShape } from '../rackbeat/resources.js';
import { defineTool, type ToolDefinition } from './define.js';
import { READ_TOOL_ANNOTATIONS } from '../rackbeat/annotations.js';
import type { UpstreamClient } from '../rackbeat/client.js';
import { deliveryShape, getDeliveryStatus } from '../rackbeat/planning.js';
import { createDocumentTool } from './documents.js';
import { changeTool, filters, getTool, listTool, sendMailField, withMail } from './factory.js';
import { DOCUMENT_LINE_TOOLS, SHIPMENT_LINE_TOOL, documentCheck, doneWords, whenLinesGiven, type OpenCheck } from './lines.js';

/** Every field optional, for an update. */
function partial<T extends z.ZodRawShape>(shape: T): { [K in keyof T]: z.ZodOptional<T[K]> } {
  return Object.fromEntries(Object.entries(shape).map(([key, schema]) => [key, (schema as z.ZodType).optional()])) as never;
}

const lines = z.array(documentLine).min(1).max(500).describe('The lines.');

const documentFilters = {
  search: filters.search,
  customerNumber: filters.number('customer_number', 'Customer number.'),
  hasItem: filters.number('has_item', 'Only documents with this item number on a line.'),
  employee: filters.number('employee_number', 'Employee number responsible.'),
  updatedFrom: filters.updatedFrom,
};

const offerBody = {
  customer_id: numberSchema.describe('Customer number.'),
  offer_date: dateSchema.optional().describe('Offer date. Default today.'),
  valid_until: dateSchema.optional().describe('Valid until.'),
  deliver_at: dateSchema.optional().describe('Expected delivery date.'),
  ...salesHeaderShape,
  lines,
};

const orderBody = {
  customer_id: numberSchema.describe('Customer number.'),
  order_date: dateSchema.optional().describe('Order date. Default today.'),
  deliver_at: dateSchema.optional().describe('Delivery date.'),
  ...salesHeaderShape,
  lines,
};

const invoiceBody = {
  customer_id: numberSchema.describe('Customer number.'),
  invoice_date: dateSchema.optional().describe('Invoice date. Default today.'),
  ...salesHeaderShape,
  lines,
};

const ORDER_DRAFT: DraftCheck = {
  path: '/orders/{number}',
  key: 'order',
  what: 'order',
  instead: 'Cancel it with cancel_order instead.',
  history: [{ path: '/orders/{number}/shipments', key: 'order_shipments' }],
};
const OFFER_DRAFT: DraftCheck = { path: '/orders/offers/{number}', key: 'offer', what: 'offer', instead: 'Reject it with reject_offer instead.', statusFlag: 'is_sent' };
const INVOICE_DRAFT: DraftCheck = {
  path: '/customer-invoices/{number}',
  key: 'customer_invoice',
  what: 'invoice',
  instead: 'Make a credit note with create_credit_note instead.',
  history: [{ path: '/customer-invoices/{number}/shipments', key: 'order_shipments' }],
};

/** An offer's lines are history once it is sent, accepted or rejected. */
const OFFER_OPEN: OpenCheck = { documentPath: '/orders/offers/{number}', documentKey: 'offer', doneFlags: ['is_sent', 'is_accepted', 'is_rejected'], what: 'offer', instead: 'Make a new offer instead.' };
const ORDER_OPEN = documentCheck('order');
const INVOICE_OPEN = documentCheck('customer_invoice');

/** The description of `lines` on an update: it replaces every line, so it is refused on a document that is done. */
const replacingLines = (check: OpenCheck, lineTools?: string) =>
  lines
    .optional()
    .describe(
      `Replaces ALL lines of the ${check.what}: lines left out are removed.${lineTools ? ` To change, add or remove one line use ${lineTools}.` : ''} Refused when the ${check.what} is ${doneWords(check)}, or Rackbeat does not say.`,
    );

// A write tool here with `functions: []` carries out none of the business functions in src/functions.ts: offers,
// orders, shipments, purchases, stock and production changes are none of them. The ones that bill, credit, post or
// create a supplier name theirs.
export const SALES_TOOLS: ToolDefinition[] = [
  // Offers
  listTool({
    name: 'list_offers',
    title: 'List Offers',
    description: 'List or search offers (quotes).',
    path: '/orders/offers',
    summary: 'Listed offers.',
    filters: {
      ...documentFilters,
      isDraft: filters.bool('is_draft', 'Drafts (true) or not (false).'),
      isSent: filters.bool('is_sent', 'Sent.'),
      isAccepted: filters.bool('is_accepted', 'Accepted by the customer.'),
      isRejected: filters.bool('is_rejected', 'Rejected.'),
      offerDateFrom: filters.date('offer_date_from', 'Offer date from'),
      offerDateTo: filters.date('offer_date_to', 'Offer date to', true),
    },
  }),
  getTool({ name: 'get_offer', title: 'Get Offer', description: 'One offer with lines and totals.', path: '/orders/offers/{number}', summary: 'Fetched offer.', segments: { number: 'Offer number.' } }),
  createDocumentTool({ name: 'create_offer', title: 'Create Offer', description: 'Create an offer (quote) for a customer.', path: '/orders/offers', draftPath: '/orders/offers/drafts', body: offerBody, summary: 'Created offer.', functions: [] }),
  changeTool({
    name: 'update_offer',
    title: 'Update Offer',
    description: `Change an offer: dates, references, address, note. Only the fields given are changed. lines, when given, replaces ALL lines of the offer; refused then when the offer is ${doneWords(OFFER_OPEN)}, or Rackbeat does not say.`,
    method: 'PUT',
    path: '/orders/offers/{number}',
    summary: 'Updated offer.',
    segments: { number: 'Offer number.' },
    body: { ...partial(offerBody), lines: replacingLines(OFFER_OPEN) },
    ...whenLinesGiven(OFFER_OPEN),
    functions: [],
  }),
  changeTool({ name: 'send_offer', title: 'Send Offer', description: "E-mail the offer to the customer's offer e-mail address, with the layout set up in Rackbeat.", method: 'POST', path: '/orders/offers/{number}/send', summary: 'Sent offer.', segments: { number: 'Offer number.' }, functions: [] }),
  changeTool({ name: 'accept_offer', title: 'Accept Offer', description: 'Mark an offer as accepted by the customer.', method: 'POST', path: '/orders/offers/{number}/accept', summary: 'Accepted offer.', segments: { number: 'Offer number.' }, functions: [] }),
  changeTool({ name: 'reject_offer', title: 'Reject Offer', description: 'Mark an offer as rejected.', method: 'POST', path: '/orders/offers/{number}/reject', summary: 'Rejected offer.', segments: { number: 'Offer number.' }, functions: [] }),
  changeTool({ name: 'convert_offer_to_order', title: 'Convert Offer to Order', description: 'Turn an accepted offer into an order.', method: 'POST', path: '/orders/offers/{number}/convert-to-order', summary: 'Converted offer.', segments: { number: 'Offer number.' }, functions: [] }),
  changeTool({
    name: 'delete_offer',
    title: 'Delete Offer',
    description: 'Delete an offer that is still a draft. A sent offer is not deleted: reject it instead.',
    method: 'DELETE',
    path: '/orders/offers/{number}',
    summary: 'Deleted offer.',
    segments: { number: 'Offer number.' },
    destructive: true,
    extraUpstream: draftReads(OFFER_DRAFT),
    before: requireDraft(OFFER_DRAFT),
    functions: [],
  }),

  // Orders
  listTool({
    name: 'list_orders',
    title: 'List Orders',
    description: 'List or search sales orders. Drafts have isBooked false; use isReadyForShipping for what can be packed.',
    path: '/orders',
    summary: 'Listed orders.',
    filters: {
      ...documentFilters,
      isBooked: filters.bool('is_booked', 'Booked (true) or drafts (false).'),
      isShipped: filters.bool('is_shipped', 'Fully shipped.'),
      isReadyForShipping: filters.bool('is_ready_for_shipping', 'Ready to be packed and shipped.'),
      isCancelled: filters.bool('is_cancelled', 'Cancelled.'),
      isArchived: filters.bool('is_archived', 'Archived.'),
      orderDateFrom: filters.date('order_date_from', 'Order date from'),
      orderDateTo: filters.date('order_date_to', 'Order date to', true),
      deliveryDateFrom: filters.date('order_delivery_date_from', 'Delivery date from'),
      deliveryDateTo: filters.date('order_delivery_date_to', 'Delivery date to', true),
      otherReference: filters.text('other_reference', "The customer's reference contains."),
    },
  }),
  getTool({ name: 'get_order', title: 'Get Order', description: 'One sales order with lines, quantities shipped and invoiced, and totals.', path: '/orders/{number}', summary: 'Fetched order.', segments: { number: 'Order number.' } }),
  listTool({
    name: 'list_unshipped_order_lines',
    title: 'List Unshipped Order Lines',
    description: 'Order lines not yet shipped, across all orders: what is ordered and what is shipped, line by line. Filter by customer, item or delivery date.',
    path: '/orders/unshipped-lines',
    summary: 'Listed unshipped lines.',
    filters: {
      customerNumber: filters.number('customer_number', 'Customer number.'),
      hasItem: filters.number('has_item', 'Item number.'),
      deliveryDateTo: filters.date('order_delivery_date_to', 'Delivery date up to', true),
      isBooked: filters.bool('is_booked', 'Only booked orders.'),
    },
  }),
  defineTool({
    name: 'rackbeat_get_delivery_status',
    title: 'Get Delivery Status (Rackbeat)',
    description:
      'Can we deliver: the unshipped lines of booked orders against stock and goods on their way. Stock goes to the earliest delivery date first; each line says what stock covers, what purchase orders cover of the rest, and in_stock, partly_in_stock, on_its_way or short. Per order: whether it can be shipped in full now. Narrow by customer, item or delivery date.',
    inputShape: {
      customerNumber: numberSchema.optional().describe("Only this customer's orders (stock still goes to earlier orders first)."),
      itemNumber: numberSchema.optional().describe('Only this item.'),
      deliveryDateTo: dateSchema.optional().describe('Only lines to be delivered by this date (YYYY-MM-DD).'),
    },
    outputShape: deliveryShape,
    annotations: READ_TOOL_ANNOTATIONS,
    returnsUpstreamContent: true,
    summary: 'Fetched delivery status.',
    upstream: [{ access: 'read', method: 'GET', path: '/orders/unshipped-lines' }],
    functions: [],
    handler: async (client: UpstreamClient, input: { customerNumber?: string; itemNumber?: string; deliveryDateTo?: string }) => getDeliveryStatus(client, input),
  }),
  createDocumentTool({ name: 'create_order', title: 'Create Order', description: 'Create a sales order for a customer.', path: '/orders', draftPath: '/orders/drafts', body: orderBody, summary: 'Created order.', functions: [] }),
  changeTool({
    name: 'update_order',
    title: 'Update Order',
    description: `Change an order: dates, references, address, note. Only the fields given are changed. lines, when given, replaces ALL lines of the order (for one line use update_order_line, add_order_line or remove_order_line); refused then when the order is ${doneWords(ORDER_OPEN)}, or Rackbeat does not say.`,
    method: 'PUT',
    path: '/orders/{number}',
    summary: 'Updated order.',
    segments: { number: 'Order number.' },
    body: { ...partial(orderBody), lines: replacingLines(ORDER_OPEN, 'update_order_line, add_order_line or remove_order_line') },
    ...whenLinesGiven(ORDER_OPEN),
    functions: [],
  }),
  ...DOCUMENT_LINE_TOOLS.filter(tool => /_order_line$/.test(tool.name) && !tool.name.includes('purchase')),
  changeTool({
    name: 'add_order_line',
    title: 'Add Order Line',
    description: 'Add one line to an order.',
    method: 'POST',
    path: '/orders/{number}/lines',
    summary: 'Added order line.',
    segments: { number: 'Order number.' },
    body: { ...documentLine.shape, delivery_date: dateSchema.optional().describe('Delivery date of the line.') },
    functions: [],
  }),
  changeTool({ name: 'book_order', title: 'Book Order', description: 'Book a draft order, so stock is reserved and it can be shipped.', method: 'POST', path: '/orders/{number}/book', summary: 'Booked order.', segments: { number: 'Order number.' }, body: { sendMail: sendMailField }, toBody: withMail, functions: [] }),
  changeTool({ name: 'send_order', title: 'Send Order Confirmation', description: "E-mail the order confirmation to the customer's order e-mail address.", method: 'POST', path: '/orders/{number}/send', summary: 'Sent order confirmation.', segments: { number: 'Order number.' }, functions: [] }),
  changeTool({ name: 'reopen_order', title: 'Reopen Order', description: 'Reopen a booked order so it can be changed.', method: 'POST', path: '/orders/{number}/reopen', summary: 'Reopened order.', segments: { number: 'Order number.' }, functions: [] }),
  changeTool({ name: 'cancel_order', title: 'Cancel Order', description: 'Cancel an order. Stock reserved for it is released; the order stays in Rackbeat as cancelled.', method: 'POST', path: '/orders/{number}/cancel', summary: 'Cancelled order.', segments: { number: 'Order number.' }, destructive: true, functions: [] }),
  changeTool({ name: 'create_shipment', title: 'Create Shipment', description: 'Create a shipment (picking list) for what can be shipped on an order.', method: 'POST', path: '/orders/{number}/create-shipment', summary: 'Created shipment.', segments: { number: 'Order number.' }, functions: [] }),
  changeTool({ name: 'ship_order', title: 'Ship Order', description: 'Create a shipment for an order and mark it shipped at once, so stock is drawn.', method: 'POST', path: '/orders/{number}/create-shipment-and-ship', summary: 'Shipped order.', segments: { number: 'Order number.' }, functions: [] }),
  changeTool({ name: 'create_back_order', title: 'Create Back Order', description: 'Move what cannot be delivered now on an order to a new back order.', method: 'POST', path: '/orders/{number}/create-back-order', summary: 'Created back order.', segments: { number: 'Order number.' }, functions: [] }),
  changeTool({
    name: 'create_invoice_from_order',
    title: 'Create Invoice from Order',
    description: 'Create a customer invoice for what is not yet invoiced on an order.',
    method: 'POST',
    path: '/orders/{number}/create-invoice',
    summary: 'Created invoice.',
    segments: { number: 'Order number.' },
    functions: ['invoice.issue'],
  }),
  changeTool({
    name: 'delete_order',
    title: 'Delete Order',
    description: 'Delete an order that is still a draft. A booked order is not deleted: cancel it instead.',
    method: 'DELETE',
    path: '/orders/{number}',
    summary: 'Deleted order.',
    segments: { number: 'Order number.' },
    destructive: true,
    extraUpstream: draftReads(ORDER_DRAFT),
    before: requireDraft(ORDER_DRAFT),
    functions: [],
  }),

  // Shipments
  listTool({
    name: 'list_shipments',
    title: 'List Shipments',
    description: 'List shipments (picking lists): what is picked and shipped.',
    path: '/order-shipments',
    summary: 'Listed shipments.',
    filters: {
      search: filters.search,
      isShipped: filters.bool('is_shipped', 'Shipped.'),
      isPicked: filters.bool('is_picked', 'Picked.'),
      orderNumber: filters.number('order_number', 'Order number.'),
      customerNumber: filters.number('customer_number', 'Customer number.'),
      location: filters.number('location', 'Location number.'),
    },
  }),
  getTool({ name: 'get_shipment', title: 'Get Shipment', description: 'One shipment with its lines.', path: '/orders/shipments/{id}', summary: 'Fetched shipment.', segments: { id: 'Shipment id.' } }),
  changeTool({ name: 'mark_shipment_picked', title: 'Mark Shipment Picked', description: 'Mark all lines of a shipment as picked. To pick part of a line, from another location or in batches, use update_shipment_line.', method: 'POST', path: '/orders/shipments/{id}/mark-picked', summary: 'Marked picked.', segments: { id: 'Shipment id.' }, functions: [] }),
  SHIPMENT_LINE_TOOL,
  changeTool({ name: 'mark_shipment_shipped', title: 'Mark Shipment Shipped', description: 'Mark a shipment as shipped, so stock is drawn.', method: 'POST', path: '/orders/shipments/{id}/mark-shipped', summary: 'Marked shipped.', segments: { id: 'Shipment id.' }, functions: [] }),

  // Customer invoices
  listTool({
    name: 'list_customer_invoices',
    title: 'List Customer Invoices',
    description: 'List or search customer invoices and credit notes. Drafts have isBooked false.',
    path: '/customer-invoices',
    summary: 'Listed customer invoices.',
    filters: {
      search: filters.search,
      customerNumber: filters.number('customer_number', 'Customer number.'),
      orderNumber: filters.number('order_number', 'Order number.'),
      isBooked: filters.bool('is_booked', 'Booked (true) or drafts (false).'),
      isCreditNote: filters.bool('is_creditnote', 'Credit notes (true) or invoices (false).'),
      isShipped: filters.bool('is_shipped', 'Shipped.'),
      invoiceDateFrom: filters.date('invoice_date_from', 'Invoice date from'),
      invoiceDateTo: filters.date('invoice_date_to', 'Invoice date to', true),
      updatedFrom: filters.updatedFrom,
    },
  }),
  getTool({ name: 'get_customer_invoice', title: 'Get Customer Invoice', description: 'One customer invoice or credit note with lines, totals and balance.', path: '/customer-invoices/{number}', summary: 'Fetched customer invoice.', segments: { number: 'Invoice number.' } }),
  createDocumentTool({
    name: 'create_customer_invoice',
    title: 'Create Customer Invoice',
    description: 'Create a customer invoice without an order.',
    path: '/customer-invoices',
    draftPath: '/customer-invoices/drafts',
    body: invoiceBody,
    summary: 'Created customer invoice.',
    // With draft false it is booked at once and passed on to the accounting system.
    functions: ['invoice.issue', 'ledger.post'],
  }),
  changeTool({
    name: 'update_customer_invoice',
    title: 'Update Customer Invoice',
    description: `Change a draft invoice. Only the fields given are changed. lines, when given, replaces ALL lines of the invoice (for one line use update_customer_invoice_line or remove_customer_invoice_line); refused then when the invoice is ${doneWords(INVOICE_OPEN)}, or Rackbeat does not say.`,
    method: 'PUT',
    path: '/customer-invoices/{number}',
    summary: 'Updated customer invoice.',
    segments: { number: 'Invoice number.' },
    body: { ...partial(invoiceBody), lines: replacingLines(INVOICE_OPEN, 'update_customer_invoice_line or remove_customer_invoice_line') },
    ...whenLinesGiven(INVOICE_OPEN),
    functions: [],
  }),
  ...DOCUMENT_LINE_TOOLS.filter(tool => tool.name.endsWith('_customer_invoice_line')),
  changeTool({
    name: 'book_customer_invoice',
    title: 'Book Customer Invoice',
    description: 'Book a draft invoice: it gets its final number and goes on to the accounting system Rackbeat is connected to.',
    method: 'POST',
    path: '/customer-invoices/{number}/book',
    summary: 'Booked customer invoice.',
    segments: { number: 'Invoice number.' },
    body: { sendMail: sendMailField },
    toBody: withMail,
    // Books invoices and credit notes alike, and passes them on to the accounting system.
    functions: ['invoice.issue', 'credit_note.issue', 'ledger.post'],
  }),
  changeTool({ name: 'send_customer_invoice', title: 'Send Customer Invoice', description: "E-mail a booked invoice to the customer's invoice e-mail address.", method: 'POST', path: '/customer-invoices/{number}/send', summary: 'Sent customer invoice.', segments: { number: 'Invoice number.' }, functions: ['invoice.issue'] }),
  changeTool({ name: 'create_credit_note', title: 'Create Credit Note', description: 'Create a credit note for a booked invoice, as a draft to check and book.', method: 'POST', path: '/customer-invoices/{number}/create-creditnote', summary: 'Created credit note.', segments: { number: 'Invoice number.' }, functions: ['credit_note.issue'] }),
  changeTool({ name: 'create_shipment_from_invoice', title: 'Create Shipment from Invoice', description: 'Create a shipment for an invoice without an order.', method: 'POST', path: '/customer-invoices/{number}/create-shipment', summary: 'Created shipment.', segments: { number: 'Invoice number.' }, functions: [] }),
  changeTool({
    name: 'delete_customer_invoice',
    title: 'Delete Customer Invoice',
    description: 'Delete an invoice that is still a draft. A booked invoice is not deleted: make a credit note instead.',
    method: 'DELETE',
    path: '/customer-invoices/{number}',
    summary: 'Deleted customer invoice.',
    segments: { number: 'Invoice number.' },
    destructive: true,
    extraUpstream: draftReads(INVOICE_DRAFT),
    before: requireDraft(INVOICE_DRAFT),
    functions: [],
  }),
  listTool({
    name: 'get_order_revenue',
    title: 'Get Order Revenue',
    description:
      "Orders with totals, cost and profit for revenue figures, filtered by period, customer, customer group or item. The period is by order date, not invoice or delivery date. Each order's totals are in the order's own currency (currency, currency_rate), with total_base_currency in the account's base currency; sum_total_total, sum_total_cost and sum_total_profit are for all matching orders, in the base currency (base_currency). A paged list of orders: the sums cover every page.",
    path: '/revenue-orders',
    summary: 'Fetched order revenue.',
    filters: {
      orderDateFrom: filters.date('order_date_from', 'Order date from'),
      orderDateTo: filters.date('order_date_to', 'Order date to', true),
      customerNumber: filters.number('customer_number', 'Customer number.'),
      customerGroup: filters.number('customer_group_number', 'Customer group number.'),
      hasItem: filters.number('has_item', 'Item number.'),
      isBooked: filters.bool('is_booked', 'Only booked orders.'),
    },
  }),
];

