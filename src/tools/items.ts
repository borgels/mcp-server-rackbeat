import { z } from 'zod/v4';
import { READ_TOOL_ANNOTATIONS, WRITE_TOOL_ANNOTATIONS } from '../rackbeat/annotations.js';
import { batchItems, batchOutputShape } from '../batch.js';
import { productPriceRow, setProductPrices } from '../rackbeat/batches.js';
import type { UpstreamClient } from '../rackbeat/client.js';
import { dateSchema, fillPath, numberSchema, pageShape, quantitySchema, readList } from '../rackbeat/resources.js';
import { getReorderList, getStockStatus, reorderListShape, stockStatusShape } from '../rackbeat/stock.js';
import { defineTool, type ToolDefinition } from './define.js';
import { changeTool, filters, getTool, listTool } from './factory.js';

/** The fields of a product or a bill of materials that a tool may set, in Rackbeat's names. */
const itemFields = {
  name: z.string().trim().min(1).max(255).describe('Name.'),
  description: z.string().trim().max(2000).optional().describe('Description.'),
  barcode: z.string().trim().max(100).optional().describe('Barcode (EAN).'),
  sales_price: quantitySchema.describe('Sales price excluding VAT, in the account currency.'),
  recommended_cost_price: quantitySchema.optional().describe('Recommended cost price, in the account currency.'),
  cost_addition_percentage: z.number().min(0).max(1000).optional().describe('Cost addition in percent.'),
  group_id: numberSchema.optional().describe('Item group number (list_settings kind item_groups).'),
  unit_id: numberSchema.optional().describe('Unit number (list_settings kind units).'),
  default_location_id: numberSchema.optional().describe('Default location number.'),
  default_supplier_id: numberSchema.optional().describe('Default supplier number.'),
  supplier_product_number: z.string().trim().max(50).optional().describe("The supplier's own number for the item."),
  min_stock: quantitySchema.optional().describe('Minimum stock: Rackbeat suggests reordering below it.'),
  min_order: quantitySchema.optional().describe('Minimum order quantity.'),
  min_sales: quantitySchema.optional().describe('Minimum sales quantity.'),
  is_barred: z.boolean().optional().describe('Barred: not to be sold or bought. Bar an item instead of deleting it.'),
  has_batch_control: z.boolean().optional().describe('Track batches.'),
  has_serial_numbers: z.boolean().optional().describe('Track serial numbers.'),
  physical: z
    .strictObject({
      weight: quantitySchema.optional(),
      weight_unit: z.string().trim().max(30).optional(),
      width: quantitySchema.optional(),
      height: quantitySchema.optional(),
      depth: quantitySchema.optional(),
      size_unit: z.string().trim().max(30).optional(),
    })
    .optional()
    .describe('Weight and size.'),
};

const bomLine = z.strictObject({
  item_id: numberSchema.describe('Item number of the component.'),
  quantity: quantitySchema.describe('Quantity of the component per unit produced.'),
  comment: z.string().trim().max(500).optional(),
  is_flexible: z.boolean().optional().describe('The quantity may be changed on the production order.'),
});

/** Every field optional, for an update. */
function partial<T extends z.ZodRawShape>(shape: T): { [K in keyof T]: z.ZodOptional<T[K]> } {
  return Object.fromEntries(Object.entries(shape).map(([key, schema]) => [key, (schema as z.ZodType).optional()])) as never;
}

const productFilters = {
  search: filters.search,
  name: filters.text('name', 'Name contains.'),
  barcode: filters.text('barcode', 'Barcode.'),
  group: filters.number('group', 'Item group number.'),
  isBarred: filters.bool('is_barred', 'Barred (true) or not barred (false).'),
  hasCustomerOrders: filters.bool('has_customer_orders', 'Only items on open customer orders.'),
  availableBelow: {
    schema: quantitySchema.optional().describe('Only items with less than this available (0 for items promised beyond stock).'),
    param: (value: number) => ({ 'simple_filter[available_quantity]': `lt,${value}` }),
  },
  updatedFrom: filters.updatedFrom,
};

export const ITEM_TOOLS: ToolDefinition[] = [
  listTool({
    name: 'list_products',
    title: 'List Products',
    description: 'List or search products with stock figures (in stock, available, on orders, purchased) and prices.',
    path: '/products',
    summary: 'Listed products.',
    filters: productFilters,
  }),
  getTool({ name: 'get_product', title: 'Get Product', description: 'One product with prices, stock figures, group, unit, default supplier and location.', path: '/products/{number}', summary: 'Fetched product.', segments: { number: 'Product number.' } }),
  getTool({ name: 'find_product_by_sku', title: 'Find Product by SKU', description: 'Find a product, or a variant of one, by its SKU.', path: '/products/find-by-sku/{sku}', summary: 'Found product.', segments: { sku: 'SKU.' } }),
  defineTool({
    name: 'rackbeat_get_stock_status',
    title: 'Get Stock Status (Rackbeat)',
    description:
      'How many of one item (product or bill of materials) are in stock, available, reserved for sales orders and production, and on purchase orders, against the minimum stock. A fixed form, the same for every item.',
    inputShape: { number: numberSchema.describe('Item number.') },
    outputShape: stockStatusShape,
    annotations: READ_TOOL_ANNOTATIONS,
    returnsUpstreamContent: true,
    summary: 'Fetched stock status.',
    upstream: [{ access: 'read', method: 'GET', path: '/items/{number}' }],
    functions: [],
    handler: async (client: UpstreamClient, input: { number: string }) => getStockStatus(client, input),
  }),
  listTool({ name: 'list_stock_by_location', title: 'List Stock by Location', description: 'Stock of one product on each location (warehouse, shelf).', path: '/products/{number}/locations', summary: 'Listed stock by location.', segments: { number: 'Product number.' } }),
  getTool({ name: 'get_item_inventory_overview', title: 'Get Item Inventory Overview', description: 'Inventory overview of one item (product or bill of materials): stock and expected stock over time.', path: '/items/{number}/inventory-overview', summary: 'Fetched inventory overview.', segments: { number: 'Item number.' } }),
  defineTool({
    name: 'rackbeat_list_item_activity',
    title: 'List Item Activity (Rackbeat)',
    description: 'The open documents one item is on: sales orders, purchase orders or production orders. Answers "who is waiting for this item" and "when do we get more".',
    inputShape: {
      number: numberSchema.describe('Item number.'),
      kind: z.enum(['orders', 'purchases', 'productions']).describe('Sales orders, purchase orders or production orders.'),
      ...pageShape,
    },
    annotations: READ_TOOL_ANNOTATIONS,
    returnsUpstreamContent: true,
    summary: 'Listed item activity.',
    upstream: [
      { access: 'read', method: 'GET', path: '/items/{number}/orders' },
      { access: 'read', method: 'GET', path: '/items/{number}/purchases' },
      { access: 'read', method: 'GET', path: '/items/{number}/productions' },
    ],
    functions: [],
    handler: async (client: UpstreamClient, input: { number: string; kind: string; page?: number; limit?: number; fields?: string }) => {
      return readList(client, `${fillPath('/items/{number}', input)}/${input.kind}`, input);
    },
  }),
  defineTool({
    name: 'rackbeat_list_item_tracking',
    title: 'List Batches or Serial Numbers (Rackbeat)',
    description: 'Batches (with expiry dates) or serial numbers of one item.',
    inputShape: {
      number: numberSchema.describe('Item number.'),
      kind: z.enum(['batches', 'serial-numbers']).describe('Batches or serial numbers.'),
      ...pageShape,
    },
    annotations: READ_TOOL_ANNOTATIONS,
    returnsUpstreamContent: true,
    summary: 'Listed tracking.',
    upstream: [
      { access: 'read', method: 'GET', path: '/items/{number}/batches' },
      { access: 'read', method: 'GET', path: '/items/{number}/serial-numbers' },
    ],
    functions: [],
    handler: async (client: UpstreamClient, input: { number: string; kind: string; page?: number; limit?: number; fields?: string }) => {
      return readList(client, `${fillPath('/items/{number}', input)}/${input.kind}`, input);
    },
  }),
  listTool({ name: 'list_product_suppliers', title: 'List Product Suppliers', description: 'The suppliers of one product, with their prices and product numbers.', path: '/products/{number}/suppliers', summary: 'Listed product suppliers.', segments: { number: 'Product number.' } }),
  defineTool({
    name: 'rackbeat_get_reorder_list',
    title: 'Get Reorder List (Rackbeat)',
    description:
      "What to reorder, from Rackbeat's reordering report: current and expected stock against the minimum, and the default supplier, in a fixed form. By default only the rows on the page Rackbeat marks to reorder now or soon; give onlyToReorder false for every row. Page through with page and limit.",
    inputShape: {
      onlyToReorder: z.boolean().optional().describe('Only rows Rackbeat marks to reorder now or soon. Default true.'),
      page: pageShape.page,
      limit: pageShape.limit,
    },
    outputShape: reorderListShape,
    annotations: READ_TOOL_ANNOTATIONS,
    returnsUpstreamContent: true,
    summary: 'Fetched reorder list.',
    upstream: [{ access: 'read', method: 'GET', path: '/reports/reordering' }],
    functions: [],
    handler: async (client: UpstreamClient, input: { onlyToReorder?: boolean; page?: number; limit?: number }) => getReorderList(client, input),
  }),
  changeTool({
    name: 'create_product',
    title: 'Create Product',
    description: 'Create a product. Give group_id or the item group number; see list_settings for groups and units.',
    method: 'POST',
    path: '/products',
    summary: 'Created product.',
    body: { number: numberSchema.describe('Product number, unique in Rackbeat.'), ...itemFields },
    // Creating a product is none of the business functions (src/functions.ts).
    functions: [],
  }),
  changeTool({
    name: 'update_product',
    title: 'Update Product',
    description: 'Change a product: name, prices, group, unit, minimum stock, default supplier or location, barred. Only the fields given are changed.',
    method: 'PUT',
    path: '/products/{number}',
    summary: 'Updated product.',
    segments: { number: 'Product number.' },
    body: partial(itemFields),
    // Changing a product is none of the business functions (src/functions.ts).
    functions: [],
  }),
  defineTool({
    name: 'rackbeat_set_product_prices',
    title: 'Set Product Prices (Rackbeat)',
    description:
      'Set sales price, recommended cost price, minimum stock or minimum order on up to 200 products in one call, one request per product. Every row is checked before anything is sent; the answer has one outcome per row (ok, failed with the reason, or unknown: may have been changed). Repeat only rows that failed.',
    inputShape: { items: batchItems(productPriceRow) },
    outputShape: batchOutputShape(),
    annotations: WRITE_TOOL_ANNOTATIONS,
    returnsUpstreamContent: true,
    summary: 'Set product prices.',
    upstream: [{ access: 'write', method: 'PUT', path: '/products/{number}' }],
    batch: { maxItems: 200, itemLogFields: ['number', 'sales_price', 'recommended_cost_price', 'min_stock', 'min_order'] },
    // Setting prices is none of the business functions (src/functions.ts).
    functions: [],
    handler: async (client: UpstreamClient, input: { items: z.infer<typeof productPriceRow>[] }) => setProductPrices(client, input),
  }),
  changeTool({
    name: 'delete_product',
    title: 'Delete Product',
    description: 'Delete a product. Rackbeat refuses a product that has been on documents or has stock movements; bar it with update_product instead.',
    method: 'DELETE',
    path: '/products/{number}',
    summary: 'Deleted product.',
    segments: { number: 'Product number.' },
    destructive: true,
    // Deleting a product is none of the business functions (src/functions.ts).
    functions: [],
  }),
  listTool({
    name: 'list_boms',
    title: 'List Bills of Materials',
    description: 'List or search bills of materials (items produced from other items), with stock figures.',
    path: '/lots',
    summary: 'Listed bills of materials.',
    filters: productFilters,
  }),
  getTool({ name: 'get_bom', title: 'Get Bill of Materials', description: 'One bill of materials with its stock figures.', path: '/lots/{number}', summary: 'Fetched bill of materials.', segments: { number: 'Bill of materials number.' } }),
  listTool({ name: 'list_bom_lines', title: 'List Bill of Materials Lines', description: 'The components of one bill of materials, with quantities.', path: '/lots/{number}/lines', summary: 'Listed bill of materials lines.', segments: { number: 'Bill of materials number.' } }),
  changeTool({
    name: 'create_bom',
    title: 'Create Bill of Materials',
    description: 'Create a bill of materials with its components.',
    method: 'POST',
    path: '/lots',
    summary: 'Created bill of materials.',
    body: {
      number: numberSchema.describe('Number, unique in Rackbeat.'),
      ...itemFields,
      sales_price: quantitySchema.optional().describe('Sales price excluding VAT.'),
      lines: z.array(bomLine).min(1).max(500).describe('Components.'),
    },
    // Creating a bill of materials is none of the business functions (src/functions.ts).
    functions: [],
  }),
  changeTool({
    name: 'update_bom',
    title: 'Update Bill of Materials',
    description: 'Change a bill of materials. Only the fields given are changed; lines, when given, replace the components.',
    method: 'PUT',
    path: '/lots/{number}',
    summary: 'Updated bill of materials.',
    segments: { number: 'Bill of materials number.' },
    body: { ...partial(itemFields), lines: z.array(bomLine).min(1).max(500).optional().describe('Components; replaces them all.') },
    // Changing a bill of materials is none of the business functions (src/functions.ts).
    functions: [],
  }),
  changeTool({
    name: 'create_batch',
    title: 'Create Batch',
    description: 'Create a batch number on an item with batch control, with an expiry date.',
    method: 'POST',
    path: '/items/{number}/batches',
    summary: 'Created batch.',
    segments: { number: 'Item number.' },
    body: {
      batch_number: z.string().trim().min(1).max(25).describe('Batch number.'),
      expiration_date: dateSchema.optional().describe('Expiry date (YYYY-MM-DD).'),
    },
    toBody: ({ batch_number, ...rest }) => ({ ...rest, number: batch_number }),
    // Creating a batch is none of the business functions (src/functions.ts).
    functions: [],
  }),
];
