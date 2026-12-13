// The Rackbeat tools against answers in the form of Rackbeat's API reference (developer.rackbeat.com).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { rackbeatToolCatalog, type GatewayJsonValue } from '../src/gateway.js';
import { historyOf } from '../src/rackbeat/checks.js';
import { stockDateProblem, todayInDenmark } from '../src/rackbeat/resources.js';
import { auditTarget } from '../src/rackbeat/audit.js';
import { BASE, gateway, texts } from './helpers.js';
import type { Stub } from './helpers.js';

const originalEnv = { ...process.env };
beforeEach(() => {
  process.env.RACKBEAT_ENABLE_WRITES = 'true';
});
afterEach(() => {
  process.env = { ...originalEnv };
});

type Call = { method: string; url: URL; body: unknown };

function calls(fetchImpl: { mock: { calls: unknown[][] } }): Call[] {
  return fetchImpl.mock.calls.map(([input, init]) => {
    const request = init as RequestInit | undefined;
    return {
      method: request?.method ?? 'GET',
      url: new URL(String(input)),
      body: request?.body === undefined ? undefined : JSON.parse(String(request.body)),
    };
  });
}

describe('reading', () => {
  it('checks the connection and gives the account, never the user behind the key', async () => {
    const { gw } = gateway({
      [`GET ${BASE}/self`]: {
        body: {
          user_account: { id: 1001, company_name: 'Demo Lager ApS', is_ready: true },
          user: { name: 'Mette Hansen', email: 'mette@demolager.test' },
        },
      },
    });
    const result = await gw.callTool('check_connection', {});
    expect(result.structuredContent).toEqual({ connected: true, companyName: 'Demo Lager ApS', ready: true });
    expect(JSON.stringify(result)).not.toContain('mette@');
  });

  it('turns the filters of a list into Rackbeat query parameters, with paging', async () => {
    const { gw, fetchImpl } = gateway({ [`GET ${BASE}/orders`]: { status: 206, body: { orders: [], total: 0, pages: 1, page: 1, limit: 20 } } });
    const result = await gw.callTool('list_orders', {
      customerNumber: 1001,
      isBooked: true,
      orderDateFrom: '2026-11-01',
      orderDateTo: '2026-11-30',
      page: 2,
      limit: 50,
    });
    expect(result.isError).toBeUndefined();
    const [call] = calls(fetchImpl);
    expect(Object.fromEntries(call!.url.searchParams)).toEqual({
      customer_number: '1001',
      is_booked: 'true',
      order_date_from: '2026-11-01 00:00:00',
      order_date_to: '2026-11-30 23:59:59',
      page: '2',
      limit: '50',
    });
  });

  it('sends item numbers with / + and spaces encoded twice, as Rackbeat asks', async () => {
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/products/ABC%252F123%252BDEF`]: { body: { product: { number: 'ABC/123+DEF' } } },
      [`GET ${BASE}/items/Bolt%252010%2520mm`]: { body: { item: { number: 'Bolt 10 mm', stock_quantity: 4 } } },
      [`POST ${BASE}/orders/drafts`]: { status: 201, body: { order: { number: 5001 } } },
    });
    expect((await gw.callTool('get_product', { number: 'ABC/123+DEF' })).isError).toBeUndefined();
    const status = await gw.callTool('get_stock_status', { number: 'Bolt 10 mm' });
    expect(status.structuredContent).toMatchObject({ number: 'Bolt 10 mm', inStock: 4 });
    // In a body the number is sent as it is.
    await gw.callTool('create_order', { customer_id: 1, lines: [{ item_id: 'ABC/123+DEF', quantity: 1 }] });
    expect(calls(fetchImpl)[2]?.body).toMatchObject({ lines: [{ item_id: 'ABC/123+DEF' }] });
    const raw = (fetchImpl.mock.calls as unknown as Array<[string]>).map(([url]) => url);
    expect(raw[0]).toBe(`${BASE}/products/ABC%252F123%252BDEF`);
  });

  it('reads the open documents of an item by kind', async () => {
    const { gw, fetchImpl } = gateway({ [`GET ${BASE}/items/1/purchases`]: { status: 206, body: { purchase_orders: [] } } });
    await gw.callTool('list_item_activity', { number: '1', kind: 'purchases' });
    expect(calls(fetchImpl)[0]?.url.pathname).toBe('/api/items/1/purchases');
  });

  it('reads a report with its filters', async () => {
    const { gw, fetchImpl } = gateway({ [`GET ${BASE}/reports/valuation`]: { status: 206, body: { items: [] } } });
    await gw.callTool('get_report', { kind: 'valuation', dateTo: '2026-12-31', location: 1001 });
    const [call] = calls(fetchImpl);
    expect(call?.url.pathname).toBe('/api/reports/valuation');
    expect(Object.fromEntries(call!.url.searchParams)).toEqual({ date_to: '2026-12-31', location: '1001' });
  });
});

describe('documents', () => {
  it('creates an order as a draft by default', async () => {
    const { gw, fetchImpl } = gateway({ [`POST ${BASE}/orders/drafts`]: { status: 201, body: { order: { number: 5001, is_booked: false } } } });
    const result = await gw.callTool('create_order', {
      customer_id: 1001,
      lines: [{ item_id: '1', quantity: 10 }],
      other_reference: 'PO 778',
      sendMail: true,
    });
    expect(result.isError).toBeUndefined();
    expect(calls(fetchImpl)).toEqual([
      {
        method: 'POST',
        url: new URL(`${BASE}/orders/drafts`),
        body: { customer_id: '1001', lines: [{ item_id: '1', quantity: 10 }], other_reference: 'PO 778' },
      },
    ]);
  });

  it('books an order at once when draft is false, and sends it by mail only when asked', async () => {
    const { gw, fetchImpl } = gateway({ [`POST ${BASE}/orders`]: { status: 201, body: { order: { number: 5002 } } } });
    await gw.callTool('create_order', { customer_id: 1001, lines: [{ item_id: '1', quantity: 1 }], draft: false, sendMail: true });
    expect(calls(fetchImpl)[0]?.body).toEqual({ customer_id: '1001', lines: [{ item_id: '1', quantity: 1 }], mail: { send: true } });
  });

  it('deletes an order that is a draft, after reading it', async () => {
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/orders/5001`]: { body: { order: { number: 5001, is_booked: false, is_shipped: false, booked_at: null, booked_by: '' } } },
      [`GET ${BASE}/orders/5001/shipments`]: { status: 206, body: { order_shipments: [], total: 0, pages: 0, page: 1, limit: 1 } },
      [`DELETE ${BASE}/orders/5001`]: { status: 200, body: {} },
    });
    const result = await gw.callTool('delete_order', { number: 5001 });
    expect(result.isError).toBeUndefined();
    expect(calls(fetchImpl).map(c => `${c.method} ${c.url.pathname}`)).toEqual(['GET /api/orders/5001', 'GET /api/orders/5001/shipments', 'DELETE /api/orders/5001']);
  });

  it('never deletes a booked order, an invoice that is booked, or a sent offer', async () => {
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/orders/5002`]: { body: { order: { number: 5002, is_booked: true } } },
      [`GET ${BASE}/customer-invoices/7001`]: { body: { customer_invoice: { number: 7001, is_booked: true } } },
      [`GET ${BASE}/orders/offers/3001`]: { body: { offer: { number: 3001, is_sent: true } } },
      [`GET ${BASE}/purchase-orders/9001`]: { body: { purchase_order: { number: 9001 } } },
      [`GET ${BASE}/orders/5003`]: { body: { order: { number: 5003, is_booked: false, is_shipped: true } } },
    });
    for (const [tool, number] of [
      ['delete_order', 5002],
      ['delete_customer_invoice', 7001],
      ['delete_offer', 3001],
      // A draft that is shipped anyway has history.
      ['delete_order', 5003],
      // No status in the answer: not known to be a draft.
      ['delete_purchase_order', 9001],
    ] as const) {
      const result = await gw.callTool(tool, { number });
      expect(result.isError, tool).toBe(true);
      expect(texts(result).join(' '), tool).toContain('Nothing was changed');
    }
    expect(calls(fetchImpl).every(c => c.method === 'GET')).toBe(true);
  });

  it('deletes an offer and an invoice that are drafts', async () => {
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/orders/offers/3002`]: { body: { offer: { number: 3002, is_sent: false, is_accepted: false } } },
      [`DELETE ${BASE}/orders/offers/3002`]: { status: 200, body: {} },
      [`GET ${BASE}/customer-invoices/7002`]: { body: { customer_invoice: { number: 7002, is_booked: false, related_invoice_numbers: [] } } },
      [`GET ${BASE}/customer-invoices/7002/shipments`]: { status: 206, body: { order_shipments: [], total: 0 } },
      [`DELETE ${BASE}/customer-invoices/7002`]: { status: 200, body: {} },
    });
    expect((await gw.callTool('delete_offer', { number: 3002 })).isError).toBeUndefined();
    expect((await gw.callTool('delete_customer_invoice', { number: 7002 })).isError).toBeUndefined();
    expect(calls(fetchImpl).map(c => c.method)).toEqual(['GET', 'DELETE', 'GET', 'GET', 'DELETE']);
  });

  it('never deletes a record that was booked, sent or used before and is a draft again', async () => {
    const { gw, fetchImpl } = gateway({
      // Reopened: no flag is set any more, but Rackbeat still says when and by whom it was booked.
      [`GET ${BASE}/orders/5101`]: { body: { order: { number: 5101, is_booked: false, booked_at: '2026-11-03 10:12:00', booked_by: '' } } },
      [`GET ${BASE}/orders/5102`]: { body: { order: { number: 5102, is_booked: false, booked_at: null, booked_by: 'Mette Hansen' } } },
      // A draft order that a shipment was made from.
      [`GET ${BASE}/orders/5103`]: { body: { order: { number: 5103, is_booked: false } } },
      [`GET ${BASE}/orders/5103/shipments`]: { status: 206, body: { order_shipments: [{ id: 1 }], total: 1 } },
      // Rackbeat does not say whether a shipment was made from it.
      [`GET ${BASE}/orders/5104`]: { body: { order: { number: 5104, is_booked: false } } },
      [`GET ${BASE}/orders/5104/shipments`]: { body: { message: 'Ok' } },
      // A reopened purchase order that was approved, sent or received before.
      [`GET ${BASE}/purchase-orders/9101`]: { body: { purchase_order: { number: 9101, is_booked: false, approved_by: { name: 'Lars' } } } },
      [`GET ${BASE}/purchase-orders/9102`]: { body: { purchase_order: { number: 9102, is_booked: false, received_at: '2026-11-04' } } },
      [`GET ${BASE}/purchase-orders/9103`]: { body: { purchase_order: { number: 9103, is_booked: false } } },
      [`GET ${BASE}/purchase-orders/9103/receipts`]: { status: 206, body: { purchase_order_receipts: [], total: 2 } },
      // An invoice with a credit note made from it, and one that was mailed.
      [`GET ${BASE}/customer-invoices/7101`]: { body: { customer_invoice: { number: 7101, is_booked: false, related_invoice_numbers: [7102] } } },
      [`GET ${BASE}/customer-invoices/7103`]: { body: { customer_invoice: { number: 7103, is_booked: false, mailed_at: '2026-11-05 08:00:00' } } },
      // An offer that is a draft again after it was sent.
      [`GET ${BASE}/orders/offers/3101`]: { body: { offer: { number: 3101, is_sent: false, sent_at: '2026-11-01 09:00:00' } } },
    });
    for (const [tool, number] of [
      ['delete_order', 5101],
      ['delete_order', 5102],
      ['delete_order', 5103],
      ['delete_order', 5104],
      ['delete_purchase_order', 9101],
      ['delete_purchase_order', 9102],
      ['delete_purchase_order', 9103],
      ['delete_customer_invoice', 7101],
      ['delete_customer_invoice', 7103],
      ['delete_offer', 3101],
    ] as const) {
      const result = await gw.callTool(tool, { number });
      expect(result.isError, `${tool} ${number}`).toBe(true);
      expect(texts(result).join(' '), `${tool} ${number}`).toContain('Nothing was changed');
    }
    expect(calls(fetchImpl).every(c => c.method === 'GET')).toBe(true);
  });

  it('marks the tools that bill or book with their business function', () => {
    const functions = Object.fromEntries(rackbeatToolCatalog.map(entry => [entry.name, entry.functions]));
    expect(functions.book_customer_invoice).toEqual(['invoice.issue', 'credit_note.issue', 'ledger.post']);
    expect(functions.create_customer_invoice).toEqual(['invoice.issue', 'ledger.post']);
    expect(functions.delete_product).toBeUndefined();
    expect(functions.create_credit_note).toEqual(['credit_note.issue']);
    expect(functions.book_supplier_invoice).toEqual(['ledger.post', 'credit_note.issue']);
    expect(functions.create_supplier_credit_note).toEqual(['credit_note.issue']);
    expect(functions.check_supplier_invoice).toEqual([]);
    expect(functions.create_supplier).toEqual(['supplier.create']);
    expect(functions.create_order).toEqual([]);
  });
});

describe('supplier invoices', () => {
  const lines = (key: string, rows: unknown[]) => ({ status: 206, body: { [key]: rows, total: rows.length, pages: 1, page: 1, limit: 250 } });
  const item = (number: string) => ({ number, name: `Vare ${number}` });

  it('checks an invoice against its purchase order, item by item', async () => {
    const { gw } = gateway({
      [`GET ${BASE}/supplier-invoices/8001`]: { body: { supplier_invoice: { number: 8001, invoice_number: 'F-2207', purchase_order_id: 9001, currency: 'DKK', is_booked: false } } },
      [`GET ${BASE}/supplier-invoices/8001/lines`]: lines('supplier_invoice_lines', [
        { id: 1, item: item('A'), name: 'Vare A', quantity: 10, line_price: 100, discount_percentage: 0 },
        { id: 2, item: item('B'), name: 'Vare B', quantity: 5, line_price: 60, discount_percentage: 0 },
        { id: 3, item: item('C'), name: 'Vare C', quantity: 2, line_price: 10, discount_percentage: 0 },
        { id: 4, item: item('D'), name: 'Vare D', quantity: 8, line_price: 50, discount_percentage: 10 },
      ]),
      [`GET ${BASE}/purchase-orders/9001/lines`]: lines('purchase_order_lines', [
        { id: 11, item: item('A'), name: 'Vare A', quantity: 10, quantity_received: 10, line_price: 100, discount_percentage: 0 },
        { id: 12, item: item('B'), name: 'Vare B', quantity: 4, quantity_received: 3, line_price: 50, discount_percentage: 0 },
        { id: 13, item: item('D'), name: 'Vare D', quantity: 8, quantity_received: 8, line_price: 45, discount_percentage: 0 },
        { id: 14, item: item('E'), name: 'Vare E', quantity: 1, quantity_received: 0, line_price: 5, discount_percentage: 0 },
      ]),
    });
    const result = await gw.callTool('check_supplier_invoice', { number: 8001 });
    expect(result.isError).toBeUndefined();
    const check = result.structuredContent as { matches: boolean; lines: Array<{ item: string; issues: string[]; invoicePrice: string | null; orderPrice: string | null; invoiced: number }> };
    expect(check).toMatchObject({ invoice: '8001', supplierInvoiceNumber: 'F-2207', purchaseOrder: '9001', currency: 'DKK', booked: false, matches: false, complete: true });
    const byItem = Object.fromEntries(check.lines.map(line => [line.item, line]));
    expect(byItem.A?.issues).toEqual([]);
    expect(byItem.B?.issues).toEqual(['invoiced_more_than_ordered', 'invoiced_more_than_received', 'price_differs']);
    expect(byItem.C?.issues).toEqual(['not_on_purchase_order']);
    // 50 less 10 % is 45: the same net price.
    expect(byItem.D).toMatchObject({ issues: [], invoicePrice: '45.00', orderPrice: '45.00' });
    expect(byItem.E).toMatchObject({ invoiced: 0, issues: [] });
  });

  it('says there is nothing to check against when the invoice has no purchase order', async () => {
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/supplier-invoices/8002`]: { body: { supplier_invoice: { number: 8002, purchase_order_id: null, is_booked: false } } },
      [`GET ${BASE}/supplier-invoices/8002/lines`]: lines('supplier_invoice_lines', [{ id: 1, item: item('A'), quantity: 1, line_price: 1 }]),
    });
    const result = await gw.callTool('check_supplier_invoice', { number: 8002 });
    expect(result.structuredContent).toMatchObject({ purchaseOrder: null, matches: null, lines: [{ item: 'A', issues: [] }] });
    expect(calls(fetchImpl).map(c => c.url.pathname)).toEqual(['/api/supplier-invoices/8002', '/api/supplier-invoices/8002/lines']);
  });

  it('changes and deletes only a supplier invoice that is not booked, and credits a booked one', async () => {
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/supplier-invoices/8003`]: { body: { supplier_invoice: { number: 8003, is_booked: false, is_received: false } } },
      [`PUT ${BASE}/supplier-invoices/8003`]: { body: { supplier_invoice: { number: 8003 } } },
      [`DELETE ${BASE}/supplier-invoices/8003`]: { body: {} },
      [`GET ${BASE}/supplier-invoices/8004`]: { body: { supplier_invoice: { number: 8004, is_booked: true } } },
      [`GET ${BASE}/supplier-invoices/8005`]: { body: { supplier_invoice: { number: 8005, is_booked: false, booked_by: 'Lars' } } },
      [`POST ${BASE}/supplier-invoices/8004/create-creditnote`]: { status: 201, body: { supplier_invoice: { number: 8006, is_creditnote: true } } },
    });
    expect((await gw.callTool('update_supplier_invoice', { number: 8003, invoice_number: 'F-2208' })).isError).toBeUndefined();
    expect((await gw.callTool('delete_supplier_invoice', { number: 8003 })).isError).toBeUndefined();
    for (const [tool, number] of [['update_supplier_invoice', 8004], ['delete_supplier_invoice', 8004], ['delete_supplier_invoice', 8005]] as const) {
      const result = await gw.callTool(tool, { number, ...(tool === 'update_supplier_invoice' ? { note: 'x' } : {}) });
      expect(result.isError, `${tool} ${number}`).toBe(true);
      expect(texts(result).join(' ')).toContain('Nothing was changed');
    }
    expect((await gw.callTool('create_supplier_credit_note', { number: 8004 })).isError).toBeUndefined();
    expect(calls(fetchImpl).filter(c => c.method !== 'GET').map(c => `${c.method} ${c.url.pathname}`)).toEqual([
      'PUT /api/supplier-invoices/8003',
      'DELETE /api/supplier-invoices/8003',
      'POST /api/supplier-invoices/8004/create-creditnote',
    ]);
  });
});

describe('document lines, prices and locations', () => {
  const order = (flags: Record<string, unknown>) => ({ body: { order: { number: 5001, is_shipped: false, is_invoiced: false, is_cancelled: false, is_archived: false, ...flags } } });

  it('changes and removes one line of an open order, and leaves a shipped or unclear one alone', async () => {
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/orders/5001`]: order({}),
      [`PUT ${BASE}/orders/5001/lines/7`]: { body: { order_line: { id: 7, quantity: 3 } } },
      [`DELETE ${BASE}/orders/5001/lines/8`]: { body: {} },
      [`GET ${BASE}/orders/5002`]: order({ number: 5002, is_shipped: true }),
      [`GET ${BASE}/orders/5003`]: { body: { order: { number: 5003, is_shipped: false } } },
    });
    expect((await gw.callTool('update_order_line', { number: 5001, lineId: 7, quantity: 3, discount_percentage: 5 })).isError).toBeUndefined();
    expect((await gw.callTool('remove_order_line', { number: 5001, lineId: 8 })).isError).toBeUndefined();
    const shipped = await gw.callTool('remove_order_line', { number: 5002, lineId: 1 });
    expect(texts(shipped).join(' ')).toContain('Ship or credit the difference instead');
    const unclear = await gw.callTool('update_order_line', { number: 5003, lineId: 1, quantity: 1 });
    expect(texts(unclear).join(' ')).toContain('Nothing was changed');
    expect((await gw.callTool('update_order_line', { number: 5001, lineId: 7 })).isError).toBe(true);
    const writes = calls(fetchImpl).filter(c => c.method !== 'GET');
    expect(writes.map(c => `${c.method} ${c.url.pathname}`)).toEqual(['PUT /api/orders/5001/lines/7', 'DELETE /api/orders/5001/lines/8']);
    expect(writes[0]?.body).toEqual({ quantity: 3, discount_percentage: 5 });
  });

  it('does not change a line of a booked customer invoice or a received purchase order', async () => {
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/customer-invoices/6001`]: { body: { customer_invoice: { number: 6001, is_booked: true } } },
      [`GET ${BASE}/purchase-orders/7001`]: { body: { purchase_order: { number: 7001, is_received: true, is_invoiced: false, is_cancelled: false } } },
      [`GET ${BASE}/purchase-orders/7002`]: { body: { purchase_order: { number: 7002, is_received: false, is_invoiced: false, is_cancelled: false } } },
      [`PUT ${BASE}/purchase-orders/7002/lines/3`]: { body: { purchase_order_line: { id: 3, quantity: 12 } } },
    });
    expect(texts(await gw.callTool('update_customer_invoice_line', { number: 6001, lineId: 1, line_price: 10 })).join(' ')).toContain('Make a credit note instead');
    expect((await gw.callTool('remove_purchase_order_line', { number: 7001, lineId: 1 })).isError).toBe(true);
    expect((await gw.callTool('update_purchase_order_line', { number: 7002, lineId: 3, quantity: 12 })).isError).toBeUndefined();
    expect(calls(fetchImpl).filter(c => c.method !== 'GET').map(c => c.url.pathname)).toEqual(['/api/purchase-orders/7002/lines/3']);
  });

  it("sets a supplier's price and a customer group's price", async () => {
    const { gw, fetchImpl } = gateway({
      [`PUT ${BASE}/suppliers/1001/products/ABC%252F1`]: { body: { item: { number: 'ABC/1' } } },
      [`PUT ${BASE}/customer-groups/3/lineables/ABC%252F1`]: { body: {} },
    });
    expect((await gw.callTool('set_supplier_price', { supplier: 1001, number: 'ABC/1', cost_price: 42.5, supplier_product_number: 'L-77' })).isError).toBeUndefined();
    expect((await gw.callTool('set_customer_group_price', { group: 3, number: 'ABC/1', sales_price: 99 })).isError).toBeUndefined();
    expect(calls(fetchImpl).map(c => c.body)).toEqual([{ cost_price: 42.5, number: 'L-77' }, { sales_price: 99 }]);
  });

  it('lists what is on several locations in one request', async () => {
    const { gw, fetchImpl } = gateway({ [`GET ${BASE}/locations/get-stock-for-many`]: { body: { locations: [] } } });
    expect((await gw.callTool('list_stock_at_locations', { locations: [1001, 1002] })).isError).toBeUndefined();
    expect(calls(fetchImpl)[0]?.url.searchParams.get('locations')).toBe('1001,1002');
  });
});

describe('planning', () => {
  const page = (key: string, rows: unknown[], pageNo = 1, pages = 1) => ({ status: 206, body: { [key]: rows, total: rows.length, pages, page: pageNo, limit: 250 } });

  it('suggests what to buy per supplier from the whole reordering report', async () => {
    const supplierA = { number: 1001, name: 'Leverandør A' };
    const routes: Record<string, Stub> = {
      [`GET ${BASE}/reports/reordering`]: (url: URL) =>
        url.searchParams.get('page') === '2'
          ? page('items', [{ number: 'B', expected_stock: 2, min_stock: 10, min_order: 12, reorder_soon: true, should_reorder: false, default_supplier: supplierA }], 2, 2)
          : page('items', [
              { number: 'A', expected_stock: 3, min_stock: 10, min_order: 0, should_reorder: true, default_supplier: supplierA },
              { number: 'C', expected_stock: 50, min_stock: 10, should_reorder: false, reorder_soon: false, default_supplier: supplierA },
              { number: 'D', expected_stock: -1, min_stock: 4, should_reorder: true, default_supplier: null },
            ], 1, 2),
    };
    const { gw } = gateway(routes);
    const result = await gw.callTool('get_reorder_suggestion', {});
    const suggestion = result.structuredContent as { suppliers: Array<{ supplier: { number: string } | null; purchaseOrderLines: unknown[] }>; complete: boolean };
    expect(suggestion.complete).toBe(true);
    const a = suggestion.suppliers.find(group => group.supplier?.number === '1001');
    expect(a?.purchaseOrderLines).toEqual([{ item_id: 'A', quantity: 7 }, { item_id: 'B', quantity: 12 }]);
    expect(suggestion.suppliers.find(group => group.supplier === null)?.purchaseOrderLines).toEqual([{ item_id: 'D', quantity: 5 }]);
    const onlyNow = await gw.callTool('get_reorder_suggestion', { supplierNumber: 1001, includeSoon: false });
    expect((onlyNow.structuredContent as typeof suggestion).suppliers).toMatchObject([{ purchaseOrderLines: [{ item_id: 'A', quantity: 7 }] }]);
  });

  it('finds an item to reorder that is on a later page of the report', async () => {
    const routes: Record<string, Stub> = {
      [`GET ${BASE}/reports/reordering`]: (url: URL) =>
        url.searchParams.get('page') === '2'
          ? page('items', [{ number: 'Z', should_reorder: true }], 2, 2)
          : page('items', [{ number: 'Y', should_reorder: false, reorder_soon: false }], 1, 2),
    };
    const { gw } = gateway(routes);
    const result = await gw.callTool('get_reorder_list', {});
    expect(result.structuredContent).toMatchObject({ items: [{ number: 'Z' }], total: 1, page: 1, pages: 1 });
  });

  it('lists what is on its way across purchase orders, earliest first, with what is late', async () => {
    const { gw } = gateway({
      [`GET ${BASE}/purchase-orders`]: page('purchase_orders', [
        { number: 9001, supplier: { number: 1001, name: 'Leverandør A' }, preferred_delivery_date: '2000-01-10', is_received: false },
        { number: 9002, supplier: { number: 1002, name: 'Leverandør B' }, preferred_delivery_date: '2999-01-10', is_received: false },
      ]),
      [`GET ${BASE}/purchase-orders/9001/lines`]: page('purchase_order_lines', [
        { item: { number: 'A' }, name: 'Vare A', quantity: 10, quantity_received: 4 },
        { item: { number: 'B' }, name: 'Vare B', quantity: 5, quantity_received: 5 },
      ]),
      [`GET ${BASE}/purchase-orders/9002/lines`]: page('purchase_order_lines', [{ item: { number: 'C' }, quantity: 2, quantity_received: 0, delivery_date: '2999-02-01 00:00:00' }]),
    });
    const result = await gw.callTool('get_incoming_goods', {});
    expect(result.structuredContent).toMatchObject({
      complete: true,
      lines: [
        { purchaseOrder: '9001', item: 'A', outstanding: 6, expected: '2000-01-10', late: true },
        { purchaseOrder: '9002', item: 'C', outstanding: 2, expected: '2999-02-01', late: false },
      ],
    });
  });

  it('says which orders can be shipped, giving stock to the earliest first', async () => {
    const item = { number: 'A', name: 'Vare A', stock_quantity: 5, purchased_quantity: 4 };
    const line = (order: number, customer: number, ordered: number, date: string) => ({
      quantities: { ordered, shipped: 0 },
      item,
      order: { number: order, customer: { number: customer, name: `Kunde ${customer}` }, deliver_at: `${date}T00:00:00+00:00`, status: { is_cancelled: false } },
    });
    const { gw } = gateway({
      [`GET ${BASE}/orders/unshipped-lines`]: page('order_lines', [line(3, 30, 6, '2026-12-20'), line(1, 10, 3, '2026-12-10'), line(2, 20, 3, '2026-12-15')]),
    });
    const result = await gw.callTool('get_delivery_status', {});
    expect(result.structuredContent).toMatchObject({
      lines: [
        { order: '1', fromStock: 3, status: 'in_stock' },
        { order: '2', fromStock: 2, fromIncoming: 1, status: 'partly_in_stock' },
        { order: '3', fromStock: 0, fromIncoming: 3, status: 'short' },
      ],
      orders: [{ order: '1', canShipInFull: true }, { order: '2', canShipInFull: false }, { order: '3', canShipInFull: false }],
    });
    const forCustomer = await gw.callTool('get_delivery_status', { customerNumber: 20 });
    expect(forCustomer.structuredContent).toMatchObject({ lines: [{ order: '2', fromStock: 2 }] });
  });
});

describe('part deliveries', () => {
  it('receives part of a line on another location in batches, on a receipt that is not yet received', async () => {
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/purchase-orders/receipts/2001`]: { body: { purchase_order_receipt: { number: 2001, is_received: false } } },
      [`PUT ${BASE}/purchase-orders/receipts/2001/lines/31`]: { body: { purchase_order_receipt_line: { id: 31, quantity: 30 } } },
    });
    const result = await gw.callTool('update_receipt_line', {
      number: 2001,
      lineId: 31,
      quantity: 30,
      location_id: 1036,
      batches: [{ number: 'B-2026-11', quantity: 30 }],
    });
    expect(result.isError).toBeUndefined();
    expect(calls(fetchImpl).map(c => `${c.method} ${c.url.pathname}`)).toEqual([
      'GET /api/purchase-orders/receipts/2001',
      'PUT /api/purchase-orders/receipts/2001/lines/31',
    ]);
    expect(calls(fetchImpl)[1]?.body).toEqual({ quantity: 30, location_id: '1036', batches: [{ number: 'B-2026-11', quantity: 30 }] });
    expect(JSON.stringify(result.structuredContent)).not.toContain('kept the quantity');
  });

  it('says so when Rackbeat kept another quantity on the line', async () => {
    const { gw } = gateway({
      [`GET ${BASE}/purchase-orders/receipts/2002`]: { body: { purchase_order_receipt: { number: 2002, is_received: false } } },
      [`PUT ${BASE}/purchase-orders/receipts/2002/lines/32`]: { body: { purchase_order_receipt_line: { id: 32, quantity: 500 } } },
    });
    const result = await gw.callTool('update_receipt_line', { number: 2002, lineId: 32, quantity: 30 });
    expect(result.isError).toBeUndefined();
    expect(texts(result).join(' ')).toContain('Rackbeat kept the quantity of the line at 500, not 30');
  });

  it('picks part of a shipment line and marks it picked', async () => {
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/orders/shipments/41`]: { body: { order_shipment: { id: 41, is_shipped: false } } },
      [`PUT ${BASE}/orders/shipments/41/lines/7`]: { body: { order_shipment_line: { id: 7, quantity: 2, is_picked: true } } },
    });
    const result = await gw.callTool('update_shipment_line', { id: 41, lineId: 7, quantity: 2, picked: true });
    expect(result.isError).toBeUndefined();
    expect(calls(fetchImpl)[1]?.body).toEqual({ quantity: 2, picked: true });
  });

  it('never changes a line of a receipt or shipment that is marked, or when Rackbeat does not say, or with nothing to change', async () => {
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/purchase-orders/receipts/2003`]: { body: { purchase_order_receipt: { number: 2003, is_received: true } } },
      [`GET ${BASE}/orders/shipments/42`]: { body: { order_shipment: { id: 42, is_shipped: true } } },
      [`GET ${BASE}/orders/shipments/43`]: { body: { order_shipment: { id: 43 } } },
    });
    for (const [tool, input] of [
      ['update_receipt_line', { number: 2003, lineId: 1, quantity: 1 }],
      ['update_shipment_line', { id: 42, lineId: 1, quantity: 1 }],
      ['update_shipment_line', { id: 43, lineId: 1, picked: true }],
      ['update_shipment_line', { id: 43, lineId: 1 }],
    ] as const) {
      const result = await gw.callTool(tool, input);
      expect(result.isError, `${tool} ${JSON.stringify(input)}`).toBe(true);
      expect(texts(result).join(' ')).toContain('Nothing was changed');
    }
    expect(calls(fetchImpl).every(c => c.method === 'GET')).toBe(true);
  });
});

describe('what no tool can do', () => {
  it('sends no bank details or payment type for a supplier', async () => {
    const { gw, fetchImpl } = gateway({});
    for (const extra of [{ bank_account: { iban: 'DK0000000000000000' } }, { payment_type: 'bank' }] as Array<Record<string, GatewayJsonValue>>) {
      const result = await gw.callTool('create_supplier', {
        company_name: 'Leverandør A',
        supplier_group_id: 1001,
        payment_terms_id: 1001,
        vat_zone: 'domestic',
        ...extra,
      });
      expect(result.isError).toBe(true);
    }
    const update = await gw.callTool('update_supplier', { number: 1001, bank_account: { iban: 'DK0000000000000000' } });
    expect(update.isError).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('offers no tool that changes settings, bank accounts or webhooks', () => {
    for (const entry of rackbeatToolCatalog) {
      for (const operation of entry.upstream.filter(op => op.access === 'write')) {
        expect(operation.path, entry.name).not.toMatch(
          /^\/(bank-accounts|webhooks|layouts|currency|payment-terms|delivery-terms|employees|fields|settings|users|iframes)/,
        );
        expect(operation.path, entry.name).not.toMatch(/update-payment-type/);
      }
    }
  });
});

describe('stock', () => {
  it('moves stock with today as the default date', async () => {
    const { gw, fetchImpl } = gateway({ [`POST ${BASE}/inventory-movements`]: { status: 201, body: {} } });
    await gw.callTool('move_stock', { reason: 'Refill', from_location_number: 1001, to_location_number: 1031, lines: [{ item_id: '1', quantity: 5 }] });
    const body = calls(fetchImpl)[0]?.body as Record<string, unknown>;
    expect(body).toMatchObject({ reason: 'Refill', from_location_number: '1001', to_location_number: '1031', lines: [{ item_id: '1', quantity: 5 }] });
    expect(body.regulated_at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('registers production with the lots Rackbeat asks for', async () => {
    const { gw, fetchImpl } = gateway({ [`POST ${BASE}/production-orders/4001/registrations`]: { status: 201, body: {} } });
    await gw.callTool('register_production', { number: 4001, lots: [{ po_lot_id: 11, quantity: 2 }] });
    expect(calls(fetchImpl)[0]?.body).toEqual({ lots: [{ line_batches: [], line_serial_numbers: [], po_lot_id: '11', quantity: 2 }] });
  });

  it('says that nothing was changed when Rackbeat refuses a change as invalid', async () => {
    const { gw } = gateway({ [`POST ${BASE}/orders/1/notes`]: { status: 422, body: { errors: { note: ['The note field is required.'] } } } });
    const result = await gw.callTool('add_note', { kind: 'order', number: 1, note: 'Call before delivery' });
    expect(result.isError).toBe(true);
    expect(texts(result).join(' ')).toContain('Nothing was changed');
    expect(texts(result).join(' ')).toContain('note is required');
    expect(texts(result).join(' ')).not.toContain('note field');
  });

  it('names the fields Rackbeat refused, with a short reason of our own and nothing of the input', async () => {
    const { gw } = gateway({
      [`POST ${BASE}/orders/drafts`]: {
        status: 422,
        body: {
          errors: {
            customer_id: ['The selected Customer is invalid.'],
            'lines.0.item_id': ['Product needed'],
            'lines.1.quantity': ['The lines.1.quantity must be a number.'],
            'delivery_address.email': ['The address jens@kunde.test is not a valid e-mail address.'],
            other_reference: ['Something new about Mette Hansen'],
            'bad key <b>': ['The selected value is invalid.'],
            message: 'Not enough stock of item 1001 for Mette Hansen',
          },
        },
      },
    });
    const result = await gw.callTool('create_order', { customer_id: 1, lines: [{ item_id: '1', quantity: 1 }] });
    expect(result.isError).toBe(true);
    const text = texts(result).join(' ');
    expect(text).toContain('customer_id names a record that does not exist');
    expect(text).toContain('lines.0.item_id is required');
    expect(text).toContain('lines.1.quantity must be a number');
    expect(text).toContain('delivery_address.email has the wrong form');
    expect(text).toContain('other_reference was not accepted');
    expect(text).toContain('general is more than there is in stock');
    expect(text).toContain('Nothing was changed');
    for (const leaked of ['jens@', 'Mette', 'bad key', '<b>', '1001', 'Product needed']) expect(text).not.toContain(leaked);
  });

  it('falls back to our own hint when a 422 names no fields', async () => {
    const { gw } = gateway({ [`POST ${BASE}/orders/drafts`]: { status: 422, raw: `${'x'.repeat(20_000)} Mette` } });
    const result = await gw.callTool('create_order', { customer_id: 1, lines: [{ item_id: '1', quantity: 1 }] });
    const text = texts(result).join(' ');
    expect(text).toContain('Rackbeat refused the input');
    expect(text).not.toContain('Mette');
  });
});

describe('history of a record', () => {
  it('reads flags, history fields and records made from it, and nothing else', () => {
    expect(historyOf({ is_booked: false, is_sent: false, booked_at: '', booked_by: null, approved_by: {}, related_invoice_numbers: [] })).toBeUndefined();
    expect(historyOf({ is_booked: false, created_at: '2026-11-01 10:00:00', updated_at: '2026-11-02 10:00:00', deliver_at: '2026-12-01', preferred_delivery_date: '2026-12-01' })).toBeUndefined();
    expect(historyOf({ booked_at: '0000-00-00 00:00:00' })).toBeUndefined();
    expect(historyOf({ is_partly_credited: true })).toBe('is_partly_credited');
    expect(historyOf({ booked_at: '2026-11-03 10:12:00' })).toBe('booked_at');
    expect(historyOf({ delivered_at: '2026-11-03' })).toBe('delivered_at');
    expect(historyOf({ emailed_by: { id: 1 } })).toBe('emailed_by');
    expect(historyOf({ related_invoice_numbers: [7102] })).toBe('related_invoice_numbers');
  });
});

describe('safety', () => {
  it('dates a stock change today or up to 31 days back, never earlier or later', () => {
    const now = new Date('2026-12-08T12:00:00Z');
    expect(stockDateProblem('2026-12-08', now)).toBeUndefined();
    expect(stockDateProblem('2026-11-07', now)).toBeUndefined();
    expect(stockDateProblem('2026-11-06', now)).toContain('more than 31 days back');
    expect(stockDateProblem('2026-12-09', now)).toContain('in the future');
    // Across the turn of the year and a leap day.
    expect(stockDateProblem('2027-12-31', new Date('2028-01-31T12:00:00Z'))).toBeUndefined();
    expect(stockDateProblem('2028-02-01', new Date('2028-03-03T12:00:00Z'))).toBeUndefined();
    expect(stockDateProblem('2028-01-31', new Date('2028-03-03T12:00:00Z'))).toContain('more than 31 days back');
  });

  it('refuses a stock move or count booked more than 31 days back before anything is sent', async () => {
    const { gw, fetchImpl } = gateway({});
    const move = await gw.callTool('move_stock', { reason: 'Refill', from_location_number: 1, to_location_number: 2, regulated_at: '2020-01-01', lines: [{ item_id: '1', quantity: 1 }] });
    const count = await gw.callTool('book_stock_count', { id: 5, regulated_at: '2020-01-01' });
    for (const result of [move, count]) {
      expect(result.isError).toBe(true);
      expect(texts(result).join(' ')).toContain('Nothing was changed');
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('logs new prices, the largest discount and that a mail address changed, but never the address', () => {
    expect(auditTarget({ number: '1', sales_price: 149, recommended_cost_price: 80 }, { write: true })).toMatchObject({ number: '1', sales_price: 149, recommended_cost_price: 80 });
    expect(auditTarget({ items: [{ number: '1', sales_price: 149 }, { number: '2', min_stock: 5 }, { number: '3' }] }, { write: true })).toMatchObject({
      itemPrices: [{ number: '1', sales_price: 149 }, { number: '2', min_stock: 5 }],
    });
    const order = auditTarget({ customer_id: '1', lines: [{ item_id: '1', quantity: 1, discount_percentage: 5 }, { item_id: '2', quantity: 1, discount_percentage: 60 }] }, { write: true });
    expect(order).toMatchObject({ largestDiscountPercentage: 60, lines: 2 });
    const customer = auditTarget({ number: '1', invoice_email: 'bogholderi@kunde.test' }, { write: true });
    expect(customer).toMatchObject({ mailChanged: true });
    expect(JSON.stringify(customer)).not.toContain('kunde.test');
    expect(auditTarget({ number: '1', delivery_address: { email: 'x@kunde.test' } }, { write: true })).toMatchObject({ mailChanged: true });
    // A read is logged as before: a search by e-mail is not a change.
    expect(auditTarget({ email: 'x@kunde.test', sales_price: 1 })).toEqual({});
  });

  it('never shows bank details: only whether a supplier has them', async () => {
    const { gw } = gateway({
      [`GET ${BASE}/suppliers/1001`]: { body: { supplier: { number: 1001, name: 'Leverandør A', bank_account: '1234 0001234567', payment_type: 'bank' } } },
      [`GET ${BASE}/suppliers`]: { status: 206, body: { suppliers: [{ number: 1001, bank_account: '1234 0001234567' }, { number: 1002, bank_account: '' }], total: 2 } },
    });
    const one = await gw.callTool('get_supplier', { number: 1001 });
    expect(one.structuredContent).toMatchObject({ supplier: { number: 1001, has_bank_account: true } });
    const all = await gw.callTool('list_suppliers', {});
    expect(all.structuredContent).toMatchObject({ suppliers: [{ has_bank_account: true }, { has_bank_account: false }] });
    expect(JSON.stringify([one, all])).not.toContain('0001234567');
  });
});

describe('today', () => {
  it('is the date in Denmark, not in UTC', () => {
    // 23:30 UTC on 31 December is 00:30 on 1 January in Copenhagen (winter time).
    expect(todayInDenmark(new Date('2026-12-31T23:30:00Z'))).toBe('2027-01-01');
    // 21:30 UTC in summer is 23:30 the same day in Copenhagen.
    expect(todayInDenmark(new Date('2026-07-01T21:30:00Z'))).toBe('2026-07-01');
  });
});

describe('review fixes before 0.2.0', () => {
  it('offers no sales or reordering report in get_report', async () => {
    const { gw, fetchImpl } = gateway({});
    for (const kind of ['sales', 'reordering']) {
      expect((await gw.callTool('get_report', { kind })).isError, kind).toBe(true);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    const report = rackbeatToolCatalog.find(entry => entry.name === 'get_report');
    expect(JSON.stringify(report?.upstream)).not.toMatch(/reports\/(sales"|reordering)/);
  });

  it('has the new names and not the old ones', () => {
    const names = rackbeatToolCatalog.map(entry => entry.name);
    for (const name of ['create_goods_receipt', 'list_stock_at_locations', 'set_prices_and_stock_limits']) expect(names).toContain(name);
    for (const name of ['receive_purchase_order', 'list_location_stock', 'set_product_prices']) expect(names).not.toContain(name);
  });

  it('creates a goods receipt without receiving it by default, and receives it in the same call with receive', async () => {
    const { gw, fetchImpl } = gateway({
      [`POST ${BASE}/purchase-orders/7001/create-receipt`]: { status: 201, body: { purchase_order_receipt: { number: 9001, is_received: false } } },
      [`POST ${BASE}/purchase-orders/receipts/9001/mark-received`]: { body: { purchase_order_receipt: { number: 9001, is_received: true } } },
    });
    expect((await gw.callTool('create_goods_receipt', { number: 7001 })).isError).toBeUndefined();
    const received = await gw.callTool('create_goods_receipt', { number: 7001, receive: true });
    expect(received.isError).toBeUndefined();
    expect(calls(fetchImpl).map(c => `${c.method} ${c.url.pathname}`)).toEqual([
      'POST /api/purchase-orders/7001/create-receipt',
      'POST /api/purchase-orders/7001/create-receipt',
      'POST /api/purchase-orders/receipts/9001/mark-received',
    ]);
  });

  it('does not mark anything received when the receipt number is not in the answer', async () => {
    const { gw, fetchImpl } = gateway({ [`POST ${BASE}/purchase-orders/7002/create-receipt`]: { status: 201, body: { ok: true } } });
    const result = await gw.callTool('create_goods_receipt', { number: 7002, receive: true });
    expect(result.isError).toBeUndefined();
    expect(texts(result).join(' ')).toContain('was not marked received');
    expect(calls(fetchImpl).map(c => c.url.pathname)).toEqual(['/api/purchase-orders/7002/create-receipt']);
  });

  it('keeps the created receipt in the answer when marking it received fails, and never says nothing was changed', async () => {
    const { gw, fetchImpl } = gateway({
      [`POST ${BASE}/purchase-orders/7003/create-receipt`]: { status: 201, body: { purchase_order_receipt: { number: 9003 } } },
      [`POST ${BASE}/purchase-orders/receipts/9003/mark-received`]: { status: 422, body: { errors: { lines: ['The lines field is invalid.'] } } },
      [`POST ${BASE}/purchase-orders/7004/create-receipt`]: { status: 201, body: { purchase_order_receipt: { number: 9004 } } },
      [`POST ${BASE}/purchase-orders/receipts/9004/mark-received`]: { status: 503, body: {} },
    });
    const refused = texts(await gw.callTool('create_goods_receipt', { number: 7003, receive: true })).join(' ');
    expect(refused).toContain('9003');
    expect(refused).toContain('"received":"failed"');
    expect(refused).toContain('Do not create another receipt');
    expect(refused).not.toContain('Nothing was changed');
    const unclear = texts(await gw.callTool('create_goods_receipt', { number: 7004, receive: true })).join(' ');
    expect(unclear).toContain('"received":"unknown"');
    expect(unclear).toContain('get_purchase_receipt');
    expect(calls(fetchImpl).filter(c => c.url.pathname.endsWith('/create-receipt'))).toHaveLength(2);
  });

  const line = { item_id: '1', quantity: 2 };

  it('replaces the lines of an open document after checking it, and never of one that is done or unclear', async () => {
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/orders/5001`]: { body: { order: { number: 5001, is_shipped: false, is_invoiced: false, is_cancelled: false, is_archived: false } } },
      [`PUT ${BASE}/orders/5001`]: { body: { order: { number: 5001 } } },
      [`GET ${BASE}/orders/5002`]: { body: { order: { number: 5002, is_shipped: false, is_invoiced: true, is_cancelled: false, is_archived: false } } },
      [`GET ${BASE}/orders/offers/3001`]: { body: { offer: { number: 3001, is_sent: true, is_accepted: false, is_rejected: false } } },
      [`GET ${BASE}/purchase-orders/7001`]: { body: { purchase_order: { number: 7001, is_received: true, is_invoiced: false, is_cancelled: false } } },
      [`GET ${BASE}/customer-invoices/6001`]: { body: { customer_invoice: { number: 6001 } } },
    });
    expect((await gw.callTool('update_order', { number: 5001, lines: [line] })).isError).toBeUndefined();
    for (const [tool, number] of [['update_order', 5002], ['update_offer', 3001], ['update_purchase_order', 7001], ['update_customer_invoice', 6001]] as const) {
      const result = await gw.callTool(tool, { number, lines: [line] });
      expect(result.isError, `${tool} ${number}`).toBe(true);
      expect(texts(result).join(' ')).toContain('Nothing was changed');
    }
    expect(calls(fetchImpl).filter(c => c.method !== 'GET').map(c => `${c.method} ${c.url.pathname}`)).toEqual(['PUT /api/orders/5001']);
  });

  it('changes the header without reading the document when no lines are given', async () => {
    const { gw, fetchImpl } = gateway({ [`PUT ${BASE}/orders/5002`]: { body: { order: { number: 5002 } } } });
    expect((await gw.callTool('update_order', { number: 5002, note: 'Ring before delivery' })).isError).toBeUndefined();
    expect(calls(fetchImpl).map(c => `${c.method} ${c.url.pathname}`)).toEqual(['PUT /api/orders/5002']);
  });

  it('says in the description that lines replaces all lines and names the line tools', () => {
    const description = (name: string) => rackbeatToolCatalog.find(entry => entry.name === name)?.description ?? '';
    for (const name of ['update_order', 'update_offer', 'update_purchase_order', 'update_customer_invoice']) expect(description(name)).toContain('replaces ALL lines');
    expect(description('update_order')).toContain('update_order_line');
    expect(description('update_purchase_order')).toContain('update_purchase_order_line');
    expect(description('update_customer_invoice')).toContain('update_customer_invoice_line');
  });

  it('never changes the supplier of a purchase order or supplier invoice', async () => {
    const { gw, fetchImpl } = gateway({
      [`GET ${BASE}/supplier-invoices/8003`]: { body: { supplier_invoice: { number: 8003, is_booked: false } } },
      [`PUT ${BASE}/supplier-invoices/8003`]: { body: { supplier_invoice: { number: 8003 } } },
      [`PUT ${BASE}/purchase-orders/7002`]: { body: { purchase_order: { number: 7002 } } },
    });
    expect((await gw.callTool('update_supplier_invoice', { number: 8003, supplier_id: 2002 })).isError).toBe(true);
    expect((await gw.callTool('update_purchase_order', { number: 7002, supplier_id: 2002 })).isError).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
    for (const name of ['update_supplier_invoice', 'update_purchase_order']) {
      const entry = rackbeatToolCatalog.find(tool => tool.name === name);
      expect(JSON.stringify(entry?.inputSchema), name).not.toContain('supplier_id');
    }
    expect((await gw.callTool('update_supplier_invoice', { number: 8003, invoice_number: 'F-1' })).isError).toBeUndefined();
    expect(calls(fetchImpl).find(c => c.method === 'PUT')?.body).toEqual({ invoice_number: 'F-1' });
  });

  it('filters inventory transactions by item, group, category and date', async () => {
    const { gw, fetchImpl } = gateway({ [`GET ${BASE}/inventory/transactions`]: { status: 206, body: { inventory_transactions: [], total: 0, pages: 1, page: 1, limit: 20 } } });
    const result = await gw.callTool('list_inventory_transactions', {
      itemFrom: 'A-1',
      itemTo: 'A-1',
      groupFrom: 3,
      groupTo: 4,
      category: 2,
      bookedDateFrom: '2026-11-01',
      bookedDateTo: '2026-11-30',
      ledgerDateFrom: '2026-10-01',
      ledgerDateTo: '2026-10-31',
    });
    expect(result.isError).toBeUndefined();
    const query = Object.fromEntries(calls(fetchImpl)[0]!.url.searchParams);
    expect(query).toMatchObject({
      item_from: 'A-1',
      item_to: 'A-1',
      item_group_from: '3',
      item_group_to: '4',
      regulation_type: '2',
      booked_date_from: '2026-11-01 00:00:00',
      booked_date_to: '2026-11-30 23:59:59',
      ledger_date_from: '2026-10-01 00:00:00',
      ledger_date_to: '2026-10-31 23:59:59',
    });
  });

  it('says that order revenue is by order date, in which currency, and paged', () => {
    const description = rackbeatToolCatalog.find(entry => entry.name === 'get_order_revenue')?.description ?? '';
    expect(description).toContain('by order date');
    expect(description).toContain('base currency');
    expect(description).toContain('Paged');
  });
});
