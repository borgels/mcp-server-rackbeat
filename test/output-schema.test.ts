// Answers in a fixed form (outputSchema): a tool that declares one maps the vendor's response into it, lists it on the
// MCP server and in the gateway catalog, and returns its data as structuredContent in that form. An answer that does
// not fit is never refused: it goes on as text only.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { rackbeatGatewayTools, rackbeatToolCatalog } from '../src/gateway.js';
import { RACKBEAT_TOOLS, mcpToolResult, OUTPUT_NOT_IN_FORM_NOTE } from '../src/tools/rackbeat.js';
import { BASE, connect, gateway, texts } from './helpers.js';

const originalEnv = { ...process.env };

beforeEach(() => {
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('RACKBEAT_')) delete process.env[name];
  }
});

afterEach(() => {
  process.env = { ...originalEnv };
});

// From the example answer of GET /products/{number} in Rackbeat's API reference.
const PRODUCT = {
  product: {
    number: '1',
    type: 'product',
    name: 'Møtrik',
    sales_price: 1,
    min_order: 500,
    min_stock: 1000,
    stock_quantity: 300,
    in_order_quantity: 0,
    available_quantity: -100,
    purchased_quantity: 0,
    used_in_production_quantity: 400,
    default_supplier: { number: 1001, name: 'Leverandør A', is_deleted: false, self: null },
    default_location: { name: 'Afsnit B', number: 1031 },
    is_barred: false,
    unit: { number: 1001, name: 'stk.' },
  },
};
const IN_FORM = {
  number: '1',
  name: 'Møtrik',
  unit: 'stk.',
  inStock: 300,
  available: -100,
  onSalesOrders: 0,
  onPurchaseOrders: 0,
  usedInProduction: 400,
  minStock: 1000,
  minOrder: 500,
  belowMinimum: true,
  defaultSupplier: { number: '1001', name: 'Leverandør A' },
  defaultLocation: { number: '1031', name: 'Afsnit B' },
  barred: false,
};
const ROUTES = { [`GET ${BASE}/items/1`]: { body: PRODUCT } };

describe('the form', () => {
  it('is declared as an object schema on the tools that have one, without format or $schema', () => {
    const status = rackbeatGatewayTools.find(t => t.name === 'get_stock_status')!;
    expect(status.outputSchema?.type).toBe('object');
    expect(status.outputSchema?.additionalProperties).toBe(false);
    expect(JSON.stringify(status.outputSchema)).not.toMatch(/"format"|\$schema/);
    expect(rackbeatGatewayTools.find(t => t.name === 'get_product')).not.toHaveProperty('outputSchema');
    expect(rackbeatToolCatalog.find(t => t.name === 'get_stock_status')?.outputSchema).toEqual(status.outputSchema);
  });

  it('has an object root on every tool that declares one', () => {
    for (const tool of rackbeatGatewayTools.filter(t => t.outputSchema)) expect(tool.outputSchema?.type, tool.name).toBe('object');
  });

  it('maps the reordering report into the form and keeps only what to reorder by default', async () => {
    const row = (number: string, should: boolean, soon: boolean) => ({
      number,
      name: `Item ${number}`,
      unit: { name: 'stk.' },
      current_stock: 2,
      expected_stock: 1,
      min_stock: 5,
      min_order: 10,
      should_reorder: should,
      reorder_soon: soon,
      default_supplier: { number: 1003, name: 'Supplier C' },
    });
    const routes = { [`GET ${BASE}/reports/reordering`]: { status: 206, body: { items: [row('a', true, false), row('b', false, true), row('c', false, false)], total: 3, pages: 1, page: 1 } } };
    const { gw } = gateway(routes);
    const some = await gw.callTool('get_reorder_list', {});
    expect((some.structuredContent as { items: Array<{ number: string }> }).items.map(r => r.number)).toEqual(['a', 'b']);
    const all = await gw.callTool('get_reorder_list', { onlyToReorder: false });
    expect(all.structuredContent).toMatchObject({ total: 3, pages: 1, page: 1 });
    expect((all.structuredContent as { items: unknown[] }).items[2]).toEqual({
      number: 'c',
      name: 'Item c',
      unit: 'stk.',
      currentStock: 2,
      expectedStock: 1,
      minStock: 5,
      minOrder: 10,
      shouldReorder: false,
      reorderSoon: false,
      defaultSupplier: { number: '1003', name: 'Supplier C' },
    });
  });
});

describe('the gateway', () => {
  it('returns the data in the form as structuredContent and as text', async () => {
    const { gw } = gateway(ROUTES);
    const result = await gw.callTool('get_stock_status', { number: '1' });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual(IN_FORM);
    const tool = RACKBEAT_TOOLS.find(t => t.name === 'rackbeat_get_stock_status')!;
    expect(tool.outputSchema!.safeParse(result.structuredContent).success).toBe(true);
    expect(texts(result)[0]).toContain(JSON.stringify(IN_FORM));
  });

  it('keeps the form for a field the vendor did not give: null, never left out', async () => {
    const { gw } = gateway({ [`GET ${BASE}/items/9002`]: { body: { product: { number: '9002' } } } });
    const result = await gw.callTool('get_stock_status', { number: '9002' });
    expect(result.structuredContent).toEqual({
      number: '9002',
      name: null,
      unit: null,
      inStock: null,
      available: null,
      onSalesOrders: null,
      onPurchaseOrders: null,
      usedInProduction: null,
      minStock: null,
      minOrder: null,
      belowMinimum: null,
      defaultSupplier: null,
      defaultLocation: null,
      barred: null,
    });
  });
});

describe('the MCP server', () => {
  it('lists the form and returns structuredContent the SDK client checks against it', async () => {
    const { mcpClient } = await connect(ROUTES);
    const { tools } = await mcpClient.listTools();
    expect(tools.find(t => t.name === 'rackbeat_get_stock_status')?.outputSchema?.type).toBe('object');
    expect(tools.find(t => t.name === 'rackbeat_get_product')?.outputSchema).toBeUndefined();
    const result = await mcpClient.callTool({ name: 'rackbeat_get_stock_status', arguments: { number: '1' } });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual(IN_FORM);
    expect(texts(result)[0]).toBe(JSON.stringify(IN_FORM));
  });

  it('passes an answer that does not fit on as text only, never refused', () => {
    const tool = RACKBEAT_TOOLS.find(t => t.name === 'rackbeat_get_stock_status')!;
    const wrong = { ...IN_FORM, inStock: '300' };
    const result = mcpToolResult(tool, wrong);
    expect(result).not.toHaveProperty('structuredContent');
    expect(result.isError).toBe(true);
    expect(texts(result)[0]).toBe(OUTPUT_NOT_IN_FORM_NOTE);
    expect(texts(result)[1]).toBe(JSON.stringify(wrong));
  });

  it('leaves a tool without a form as it was: text only', () => {
    const tool = RACKBEAT_TOOLS.find(t => t.name === 'rackbeat_get_product')!;
    expect(mcpToolResult(tool, { id: 'i1' })).not.toHaveProperty('structuredContent');
  });
});
