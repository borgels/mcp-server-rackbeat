// The batch tools through the gateway (src/batch.ts, src/rackbeat/batches.ts).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { rackbeatToolCatalog, MAX_BATCH_ITEMS } from '../src/gateway.js';
import { todayInDenmark } from '../src/rackbeat/resources.js';
import { BASE, gateway, texts } from './helpers.js';

const originalEnv = { ...process.env };
beforeEach(() => {
  process.env.RACKBEAT_ENABLE_WRITES = 'true';
});
afterEach(() => {
  process.env = { ...originalEnv };
});

describe('batch tools through the gateway', () => {
  it('exports the limit', () => {
    expect(MAX_BATCH_ITEMS).toBe(200);
  });

  it('publishes the batch in the catalog, with the fields a host may log per row', () => {
    const prices = rackbeatToolCatalog.find(entry => entry.name === 'set_prices_and_stock_limits');
    expect(prices?.batch).toEqual({
      itemsField: 'items',
      maxItems: 200,
      itemLogFields: ['number', 'sales_price', 'recommended_cost_price', 'min_stock', 'min_order'],
    });
    expect(rackbeatToolCatalog.find(entry => entry.name === 'create_product')?.batch).toBeUndefined();
    for (const entry of rackbeatToolCatalog.filter(e => e.batch)) {
      for (const field of entry.batch!.itemLogFields) {
        const items = (entry.inputSchema.properties as Record<string, { items: { properties: Record<string, unknown> } }>).items;
        expect(items?.items.properties, `${entry.name}.${field}`).toHaveProperty(field);
      }
    }
  });

  it('refuses a bad row before anything is sent', async () => {
    const { gw, fetchImpl } = gateway({});
    const result = await gw.callTool('set_prices_and_stock_limits', { items: [{ number: '1', sales_price: 1 }, { number: '2', sales_price: '1,5' }] });
    expect(result.isError).toBe(true);
    expect(texts(result).join(' ')).toContain('items[1].sales_price');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refuses duplicate rows before anything is sent', async () => {
    const { gw, fetchImpl } = gateway({});
    const result = await gw.callTool('set_prices_and_stock_limits', { items: [{ number: '1', sales_price: 1 }, { number: '1', sales_price: 2 }] });
    expect(result.isError).toBe(true);
    expect(texts(result)[0]).toContain('Nothing was sent');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('creates each row on its own and answers per row', async () => {
    const { gw, fetchImpl } = gateway({ [`POST ${BASE}/inventory-adjustments`]: { status: 201, body: { inventory_adjustment: { id: 1 } } } });
    const result = await gw.callTool('create_stock_adjustments', { items: [row('A'), row('B'), row('C')] });
    expect(result.isError).toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(result.structuredContent).toMatchObject({ total: 3, ok: 3, failed: 0, unknown: 0 });
    expect(texts(result)[0]).toContain('All 3 rows were carried out.');
  });

  it('sends one request per row, and a partly refused batch is not an error and says what happened', async () => {
    const { gw, fetchImpl } = gateway({
      [`PUT ${BASE}/products/1`]: { body: { product: { number: '1' } } },
      [`PUT ${BASE}/products/2`]: { status: 404, body: {} },
      [`PUT ${BASE}/products/3`]: { status: 500, body: {} },
    });
    const result = await gw.callTool('set_prices_and_stock_limits', {
      items: [
        { number: '1', sales_price: 10 },
        { number: '2', sales_price: 20 },
        { number: '3', sales_price: 30 },
      ],
    });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({ sales_price: 10 });
    expect(result.isError).toBeUndefined();
    const data = result.structuredContent as { items: Array<{ status: string }> };
    expect(data.items.map(i => i.status)).toEqual(['ok', 'failed', 'unknown']);
    const text = texts(result)[0] ?? '';
    expect(text).toContain('1 of 3 rows were carried out.');
    expect(text).toContain('may have been carried out');
    expect(text).not.toContain('changed nothing');
  });

  it('is an error, with the outcome per row, only when every row failed', async () => {
    const { gw } = gateway({ [`POST ${BASE}/inventory-adjustments`]: { status: 422, body: { errors: { location: ['bad'] } } } });
    const result = await gw.callTool('create_stock_adjustments', { items: [row('A'), row('B')] });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ ok: 0, failed: 2, unknown: 0 });
    expect(texts(result)[0]).toContain('changed nothing');
  });

  it('is not an error when the system answered with a 5xx: the rows may have been carried out', async () => {
    const { gw } = gateway({ [`POST ${BASE}/inventory-adjustments`]: { status: 500, body: {} } });
    const result = await gw.callTool('create_stock_adjustments', { items: [row('A')] });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ ok: 0, failed: 0, unknown: 1 });
    expect(texts(result)[0]).not.toContain('changed nothing');
  });

  it('turns a stock adjustment row into the body Rackbeat documents', async () => {
    const { gw, fetchImpl } = gateway({ [`POST ${BASE}/inventory-adjustments`]: { status: 201, body: {} } });
    await gw.callTool('create_stock_adjustments', {
      items: [{ item_id: '1', quantity: 12, mode: 'set', location: 1001, reason: 'Counted', regulated_at: todayInDenmark() }],
      book: true,
    });
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({
      item_id: '1',
      quantity: 12,
      location: '1001',
      reason: 'Counted',
      adjustment_type: 'quantity',
      regulate_diff: true,
      regulated_at: todayInDenmark(),
      book: true,
    });
  });

  it('refuses a stock adjustment dated in the future, more than 31 days back, or of 0, before anything is sent', async () => {
    const { gw, fetchImpl } = gateway({});
    const future = await gw.callTool('create_stock_adjustments', { items: [{ ...row('A'), regulated_at: '2999-01-01' }] });
    expect(future.isError).toBe(true);
    const old = await gw.callTool('create_stock_adjustments', { items: [{ ...row('A'), regulated_at: '2020-01-01' }] });
    expect(old.isError).toBe(true);
    expect(texts(old).join(' ')).toContain('more than 31 days back');
    const zero = await gw.callTool('create_stock_adjustments', { items: [{ ...row('A'), quantity: 0 }] });
    expect(zero.isError).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

function row(item: string) {
  return { item_id: item, quantity: -2, location: '1001', reason: 'Damaged' };
}
