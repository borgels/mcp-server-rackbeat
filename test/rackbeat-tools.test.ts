// The Rackbeat tools against answers in the form of Rackbeat's API reference (developer.rackbeat.com).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { rackbeatToolCatalog, type GatewayJsonValue } from '../src/gateway.js';
import { todayInDenmark } from '../src/rackbeat/resources.js';
import { BASE, gateway, texts } from './helpers.js';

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
      [`GET ${BASE}/orders/5001`]: { body: { order: { number: 5001, is_booked: false, is_shipped: false } } },
      [`DELETE ${BASE}/orders/5001`]: { status: 200, body: {} },
    });
    const result = await gw.callTool('delete_order', { number: 5001 });
    expect(result.isError).toBeUndefined();
    expect(calls(fetchImpl).map(c => c.method)).toEqual(['GET', 'DELETE']);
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
      [`GET ${BASE}/customer-invoices/7002`]: { body: { customer_invoice: { number: 7002, is_booked: false } } },
      [`DELETE ${BASE}/customer-invoices/7002`]: { status: 200, body: {} },
    });
    expect((await gw.callTool('delete_offer', { number: 3002 })).isError).toBeUndefined();
    expect((await gw.callTool('delete_customer_invoice', { number: 7002 })).isError).toBeUndefined();
    expect(calls(fetchImpl).map(c => c.method)).toEqual(['GET', 'DELETE', 'GET', 'DELETE']);
  });

  it('marks the tools that bill or book with their business function', () => {
    const functions = Object.fromEntries(rackbeatToolCatalog.map(entry => [entry.name, entry.functions]));
    expect(functions.book_customer_invoice).toEqual(['invoice.issue', 'credit_note.issue', 'ledger.post']);
    expect(functions.create_customer_invoice).toEqual(['invoice.issue', 'ledger.post']);
    expect(functions.delete_product).toBeUndefined();
    expect(functions.create_credit_note).toEqual(['credit_note.issue']);
    expect(functions.book_supplier_invoice).toEqual(['ledger.post']);
    expect(functions.create_supplier).toEqual(['supplier.create']);
    expect(functions.create_order).toEqual([]);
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
    expect(texts(result).join(' ')).not.toContain('note field');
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
