import { z } from 'zod/v4';
import { WRITE_TOOL_ANNOTATIONS } from '../rackbeat/annotations.js';
import type { UpstreamClient } from '../rackbeat/client.js';
import { nestedFailuresAsStatus } from '../errors.js';
import { addressSchema, fillPath, numberSchema, vatZone } from '../rackbeat/resources.js';
import { defineTool, type ToolDefinition } from './define.js';
import { changeTool, filters, getTool, listTool } from './factory.js';

/**
 * Customers and suppliers. A supplier's bank account and payment type are never sent: no tool can set or change
 * where money goes (they are left out of the schemas, which reject unknown fields).
 */

const contactFields = {
  company_vat: z.string().trim().max(50).optional().describe('VAT or company registration number.'),
  address_street: z.string().trim().max(255).optional(),
  address_street2: z.string().trim().max(255).optional(),
  address_zipcode: z.string().trim().max(20).optional(),
  address_city: z.string().trim().max(255).optional(),
  address_state: z.string().trim().max(255).optional(),
  address_country: z.string().trim().max(255).optional(),
  contact_email: z.string().trim().max(80).optional().describe('E-mail.'),
  contact_phone: z.string().trim().max(80).optional().describe('Phone.'),
  currency: z.string().regex(/^[A-Z]{3}$/).optional().describe('ISO 4217 currency code.'),
  delivery_terms_id: numberSchema.optional().describe('Delivery terms number.'),
  layout_id: numberSchema.optional().describe('Layout number for documents.'),
  locale: z.string().regex(/^[a-zA-Z]{2}$/).optional().describe('Language of documents, two letters ("da").'),
  our_reference_id: numberSchema.optional().describe('Employee number shown as our reference.'),
  is_barred: z.boolean().optional().describe('Barred: no new documents. Bar instead of deleting.'),
};

const customerFields = {
  company_name: z.string().trim().min(1).max(255).describe('Name.'),
  customer_group_id: numberSchema.describe('Customer group number (list_settings kind customer_groups).'),
  payment_terms_id: numberSchema.describe('Payment terms number (list_settings kind payment_terms).'),
  vat_zone: vatZone.describe('VAT zone.'),
  ...contactFields,
  ean: z.string().trim().max(13).optional().describe('EAN number for e-invoices.'),
  invoice_email: z.string().trim().max(80).optional().describe('E-mail invoices go to.'),
  order_email: z.string().trim().max(80).optional().describe('E-mail order confirmations go to.'),
  offer_email: z.string().trim().max(80).optional().describe('E-mail offers go to.'),
  general_discount_percentage: z.number().min(0).max(100).optional().describe('General discount in percent.'),
  delivery_address: addressSchema.extend({ same_as_billing: z.boolean().optional() }).optional().describe('Delivery address.'),
};

const supplierFields = {
  company_name: z.string().trim().min(1).max(255).describe('Name.'),
  supplier_group_id: numberSchema.describe('Supplier group number (list_settings kind supplier_groups).'),
  payment_terms_id: numberSchema.describe('Payment terms number (list_settings kind payment_terms).'),
  vat_zone: vatZone.describe('VAT zone.'),
  ...contactFields,
  expected_delivery_time: z.number().int().min(0).max(3650).optional().describe('Expected delivery time in days.'),
};

function partial<T extends z.ZodRawShape>(shape: T): { [K in keyof T]: z.ZodOptional<T[K]> } {
  return Object.fromEntries(Object.entries(shape).map(([key, schema]) => [key, (schema as z.ZodType).optional()])) as never;
}

const partyFilters = {
  search: filters.search,
  name: filters.text('company_name', 'Name contains.'),
  email: filters.text('email', 'E-mail.'),
  group: filters.number('group', 'Group number.'),
  isBarred: filters.bool('is_barred', 'Barred (true) or not barred (false).'),
  updatedFrom: filters.updatedFrom,
};

/** The records a note can be put on, with the path of their notes. */
export const NOTE_PATHS = {
  order: '/orders/{number}/notes',
  customer: '/customers/{number}/notes',
  supplier: '/suppliers/{number}/notes',
  purchase_order: '/purchase-orders/{number}/notes',
  customer_invoice: '/customer-invoices/{number}/notes',
  supplier_invoice: '/supplier-invoices/{number}/notes',
} as const;

type NoteKind = keyof typeof NOTE_PATHS;

// A write tool here with `functions: []` carries out none of the business functions in src/functions.ts; only
// create_supplier names one (supplier.create).
export const PARTNER_TOOLS: ToolDefinition[] = [
  listTool({ name: 'list_customers', title: 'List Customers', description: 'List or search customers.', path: '/customers', summary: 'Listed customers.', filters: partyFilters }),
  getTool({ name: 'get_customer', title: 'Get Customer', description: 'One customer with addresses, e-mails, terms and group.', path: '/customers/{number}', summary: 'Fetched customer.', segments: { number: 'Customer number.' } }),
  listTool({ name: 'list_customer_contacts', title: 'List Customer Contacts', description: 'The contact persons of one customer.', path: '/customers/{number}/contacts', summary: 'Listed customer contacts.', segments: { number: 'Customer number.' } }),
  listTool({ name: 'list_customer_prices', title: 'List Customer Prices', description: 'Special prices and discounts one customer has on items.', path: '/customers/{number}/lineables', summary: 'Listed customer prices.', segments: { number: 'Customer number.' } }),
  changeTool({
    name: 'set_customer_group_price',
    title: 'Set Customer Group Price',
    description: 'Set the special sales price one customer group has on one item (product or bill of materials). Customers in the group get it on new orders, offers and invoices.',
    method: 'PUT',
    path: '/customer-groups/{group}/lineables/{number}',
    summary: 'Set customer group price.',
    segments: { group: 'Customer group number.', number: 'Item number.' },
    body: { sales_price: z.number().finite().nonnegative().lte(1e12).describe('Unit sales price excluding VAT.') },
    functions: [],
  }),
  changeTool({ name: 'create_customer', title: 'Create Customer', description: 'Create a customer.', method: 'POST', path: '/customers', summary: 'Created customer.', body: { number: z.number().int().positive().optional().describe('Customer number. Default: the next free one.'), ...customerFields }, functions: [] }),
  changeTool({ name: 'update_customer', title: 'Update Customer', description: 'Change a customer: address, e-mails, terms, group, barred. Only the fields given are changed.', method: 'PUT', path: '/customers/{number}', summary: 'Updated customer.', segments: { number: 'Customer number.' }, body: partial(customerFields), functions: [] }),
  changeTool({
    name: 'add_customer_contact',
    title: 'Add Customer Contact',
    description: 'Add a contact person to a customer.',
    method: 'POST',
    path: '/customers/{number}/contacts',
    summary: 'Added contact.',
    segments: { number: 'Customer number.' },
    body: {
      name: z.string().trim().min(1).max(80).describe('Name.'),
      contact_email: z.string().trim().max(80).optional().describe('E-mail.'),
      contact_phone: z.string().trim().max(80).optional().describe('Phone.'),
      role: z.string().trim().max(80).optional().describe('Role or job title.'),
      cc_order: z.boolean().optional().describe('Gets a copy of order confirmations.'),
      cc_invoice: z.boolean().optional().describe('Gets a copy of invoices.'),
    },
    functions: [],
  }),
  listTool({ name: 'list_suppliers', title: 'List Suppliers', description: 'List or search suppliers.', path: '/suppliers', summary: 'Listed suppliers.', filters: partyFilters }),
  getTool({ name: 'get_supplier', title: 'Get Supplier', description: 'One supplier with address, terms, group and expected delivery time.', path: '/suppliers/{number}', summary: 'Fetched supplier.', segments: { number: 'Supplier number.' } }),
  listTool({ name: 'list_supplier_products', title: 'List Supplier Products', description: "The products one supplier delivers, with the supplier's prices, product numbers and minimum orders.", path: '/suppliers/{number}/products', summary: 'Listed supplier products.', segments: { number: 'Supplier number.' } }),
  changeTool({
    name: 'set_supplier_price',
    title: 'Set Supplier Price',
    description: "Set what one supplier charges for one product: the supplier's price, discount, minimum order and their product number, or switch the product off for that supplier. Only the fields given are changed.",
    method: 'PUT',
    path: '/suppliers/{supplier}/products/{number}',
    summary: 'Set supplier price.',
    segments: { supplier: 'Supplier number.', number: 'Product number.' },
    body: {
      cost_price: z.number().finite().nonnegative().lte(1e12).optional().describe("The supplier's unit price, in the supplier's currency."),
      discount_percentage: z.number().min(0).max(100).optional().describe('Discount in percent from this supplier.'),
      min_order: z.number().finite().nonnegative().lte(1e12).optional().describe('Minimum quantity to order from this supplier.'),
      supplier_product_number: z.string().trim().min(1).max(100).optional().describe("The supplier's own number for the product."),
      enabled: z.boolean().optional().describe('false: the supplier no longer delivers the product.'),
    },
    toBody: ({ supplier_product_number, ...fields }) => ({ ...fields, ...(supplier_product_number !== undefined ? { number: supplier_product_number } : {}) }),
    // A purchase price is not a payment; no business function in src/functions.ts.
    functions: [],
  }),
  getTool({ name: 'get_supplier_delivery_time', title: 'Get Supplier Delivery Time', description: 'Average delivery time of one supplier, from the goods received.', path: '/suppliers/{number}/avg-delivery-time', summary: 'Fetched delivery time.', segments: { number: 'Supplier number.' } }),
  changeTool({
    name: 'create_supplier',
    title: 'Create Supplier',
    description: "Create a supplier. Bank details and payment type cannot be set here; they are set in Rackbeat itself.",
    method: 'POST',
    path: '/suppliers',
    summary: 'Created supplier.',
    body: { number: z.number().int().positive().optional().describe('Supplier number. Default: the next free one.'), ...supplierFields },
    functions: ['supplier.create'],
  }),
  changeTool({
    name: 'update_supplier',
    title: 'Update Supplier',
    description: 'Change a supplier: address, e-mail, terms, group, delivery time, barred. Only the fields given are changed. Bank details and payment type cannot be changed here.',
    method: 'PUT',
    path: '/suppliers/{number}',
    summary: 'Updated supplier.',
    segments: { number: 'Supplier number.' },
    body: partial(supplierFields),
    // Changing a supplier's address or terms is none of the business functions; bank details cannot be sent.
    functions: [],
  }),
  defineTool({
    name: 'rackbeat_add_note',
    title: 'Add Note (Rackbeat)',
    description: 'Put an internal note on an order, a customer, a supplier, a purchase order, a customer invoice or a supplier invoice.',
    inputShape: {
      kind: z.enum(Object.keys(NOTE_PATHS) as [NoteKind, ...NoteKind[]]).describe('What the note is on.'),
      number: numberSchema.describe('Number of the record.'),
      note: z.string().trim().min(1).max(5000).describe('The note.'),
    },
    annotations: WRITE_TOOL_ANNOTATIONS,
    returnsUpstreamContent: true,
    summary: 'Added note.',
    upstream: Object.values(NOTE_PATHS).map(path => ({ access: 'write' as const, method: 'POST' as const, path })),
    // A note is none of the business functions (src/functions.ts).
    functions: [],
    handler: async (client: UpstreamClient, input: { kind: NoteKind; number: string; note: string }) =>
      nestedFailuresAsStatus(await client.post(fillPath(NOTE_PATHS[input.kind], input), { note: input.note })),
  }),
];
