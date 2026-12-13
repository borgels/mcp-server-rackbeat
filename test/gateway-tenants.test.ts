import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API_KEY_HEADER, RackbeatClient } from '../src/rackbeat/client.js';
import { createRackbeatGateway, rackbeatGatewayTools, rackbeatToolCatalog, type GatewayJsonObject } from '../src/gateway.js';
import { RACKBEAT_TOOLS } from '../src/tools/rackbeat.js';
import { BASE, auditLines, connect, stubFetch, texts } from './helpers.js';

const originalEnv = { ...process.env };
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rackbeat-mcp-'));
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('RACKBEAT_')) {
      delete process.env[name];
    }
  }
});

afterEach(() => {
  process.env = { ...originalEnv };
  rmSync(dir, { recursive: true, force: true });
});

/** Placeholder credentials, built at runtime: long enough to be redacted by value. */
const fakeKey = (label: string) => `${label}-${'x'.repeat(12)}`;
// Keys with no piece of six characters in common: the redactor also removes any such piece of its own key.
const KEY_A = 'alpha-0123456789-kq';
const KEY_B = 'bravo-zyxwvutsrq-MP';
const ENV_KEY = 'envkey-ABCDEFGHIJ-77'; // gitleaks:allow

/** Upstream that answers every request with an error body echoing `echo`. */
function echoingFetch(echo: string) {
  return vi.fn(
    async () =>
      new Response(`upstream rejected credentials ${echo}`, { status: 400, headers: { 'content-type': 'text/plain' } }),
  ) as unknown as typeof fetch;
}

function headersOf(init?: RequestInit): Record<string, string> {
  return (init?.headers ?? {}) as Record<string, string>;
}

describe('explicit gateway credentials', () => {
  it('requires apiKey, defaults baseUrl to the one Rackbeat host, and ignores the environment', async () => {
    process.env.RACKBEAT_API_KEY = ENV_KEY;
    process.env.RACKBEAT_BASE_URL = 'https://elsewhere.test/api';

    expect(() => createRackbeatGateway({ baseUrl: BASE } as never)).toThrow(/requires options\.apiKey/);
    const fetchImpl = stubFetch({ ['GET https://app.rackbeat.com/api/self']: { body: { user_account: { name: 'Demo' } } } });
    const gw = createRackbeatGateway({ apiKey: KEY_A, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect((await gw.callTool('check_connection', {})).isError).toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(() => createRackbeatGateway({ apiKey: '  ', baseUrl: BASE })).toThrow(/requires options\.apiKey/);
    expect(() => createRackbeatGateway(undefined as never)).toThrow(/requires options\.apiKey/);
  });

  it('never reads credential variables from process.env, even when they are set', async () => {
    const reads = new Set<string>();
    const env = { ...process.env, RACKBEAT_API_KEY: ENV_KEY, RACKBEAT_BASE_URL: BASE };
    process.env = new Proxy(env, {
      get(target, property, receiver) {
        if (typeof property === 'string') {
          reads.add(property);
        }
        return Reflect.get(target, property, receiver);
      },
    });

    expect(() => createRackbeatGateway({ baseUrl: BASE } as never)).toThrow(/requires options\.apiKey/);

    const fetchImpl = stubFetch({ [`GET ${BASE}/products/i1`]: { body: { id: 'i1' } } });
    const gw = createRackbeatGateway({ apiKey: KEY_A, baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });
    const result = await gw.callTool('get_product', { number: 'i1' });
    expect(result.isError).toBeUndefined();
    expect(headersOf(fetchImpl.mock.calls[0]?.[1])[API_KEY_HEADER]).toBe(`Bearer ${KEY_A}`);

    expect(reads.has('RACKBEAT_API_KEY')).toBe(false);
    expect(reads.has('RACKBEAT_BASE_URL')).toBe(false);
  });

  it('still reads credentials from the environment in the standalone client', async () => {
    process.env.RACKBEAT_API_KEY = ENV_KEY;
    process.env.RACKBEAT_BASE_URL = BASE;
    const fetchImpl = vi.fn(async () => Response.json({})) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
    await new RackbeatClient({ fetchImpl }).get('/items/1');
    expect(headersOf(fetchImpl.mock.calls[0]?.[1] as RequestInit)[API_KEY_HEADER]).toBe(`Bearer ${ENV_KEY}`);
  });
});

describe('per-instance redaction', () => {
  it('redacts each instance’s own key in its tool results', async () => {
    const a = createRackbeatGateway({ apiKey: KEY_A, baseUrl: BASE, fetchImpl: echoingFetch(KEY_A) });
    const b = createRackbeatGateway({ apiKey: KEY_B, baseUrl: BASE, fetchImpl: echoingFetch(KEY_B) });

    const resultA = texts(await a.callTool('get_product', { number: 'i1' })).join(' ');
    const resultB = texts(await b.callTool('get_product', { number: 'i1' })).join(' ');
    // The echoing error body is never read into the result; the key is not there in any form.
    expect(resultA).not.toContain(KEY_A);
    expect(resultB).not.toContain(KEY_B);
  });

  it('keeps redactors separate: an instance holds only its own secrets', () => {
    const a = new RackbeatClient({ apiKey: KEY_A, baseUrl: BASE, credentialEnv: {} });
    const b = new RackbeatClient({ apiKey: KEY_B, baseUrl: BASE, credentialEnv: {} });
    expect(a.redactor.hasSecret(KEY_A)).toBe(true);
    expect(a.redactor.hasSecret(KEY_B)).toBe(false);
    expect(b.redactor.hasSecret(KEY_B)).toBe(true);
    expect(b.redactor.hasSecret(KEY_A)).toBe(false);
    // B neither knows nor needs A's key: its text is only redacted for its own.
    expect(b.redactor.redact(`a=${KEY_A} b ${KEY_B}`)).toBe(`a=${KEY_A} b ‹redacted›`);
  });

  it('does not accumulate keys of earlier instances', () => {
    // 50 instances (not more): each runs the key check against our own texts, and 50 show the point in a fraction
    // of the time.
    for (let index = 0; index < 50; index += 1) {
      createRackbeatGateway({ apiKey: `short-lived-key-${index}`, baseUrl: BASE });
    }
    const fresh = new RackbeatClient({ apiKey: KEY_A, baseUrl: BASE, credentialEnv: {} });
    expect(fresh.redactor.redact('short-lived-key-7')).toBe('short-lived-key-7');
  });

  it('redacts audit records with the key of the instance that ran the call', async () => {
    process.env.RACKBEAT_AUDIT_LOG = join(dir, 'audit.jsonl');
    const failing = (key: string) =>
      vi.fn(async () => {
        throw new TypeError(`connection refused while sending ${key}`);
      }) as unknown as typeof fetch;
    const a = createRackbeatGateway({ apiKey: KEY_A, baseUrl: BASE, fetchImpl: failing(KEY_A), maxAttempts: 1 });
    const b = createRackbeatGateway({ apiKey: KEY_B, baseUrl: BASE, fetchImpl: failing(KEY_B), maxAttempts: 1 });
    await a.callTool('get_product', { number: 'i1' }, { requestId: 'a' });
    await b.callTool('get_product', { number: 'i1' }, { requestId: 'b' });

    const errors = auditLines(process.env.RACKBEAT_AUDIT_LOG).filter(line => line.action === 'error');
    expect(errors.map(line => line.requestId)).toEqual(['a', 'b']);
    const log = JSON.stringify(errors);
    expect(log).not.toContain(KEY_A);
    expect(log).not.toContain(KEY_B);
  });

  it('redacts with the server client’s key on the MCP path', async () => {
    const tool = RACKBEAT_TOOLS.find(t => t.name === 'rackbeat_get_product')!;
    const original = tool.handler;
    tool.handler = async () => {
      throw new Error('failed with test-api-key');
    };
    try {
      const { mcpClient } = await connect();
      const result = await mcpClient.callTool({ name: 'rackbeat_get_product', arguments: { number: 'i1' } });
      expect(texts(result).join(' ')).not.toContain('test-api-key');
    } finally {
      tool.handler = original;
    }
  });

  it('lets a dropped instance and its key be garbage collected', async () => {
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    let gateway: ReturnType<typeof createRackbeatGateway> | undefined = createRackbeatGateway({
      apiKey: fakeKey('qjvwpzkh'),
      baseUrl: BASE,
    });
    const ref = new WeakRef(gateway);
    gateway = undefined;
    for (let attempt = 0; attempt < 10 && ref.deref(); attempt += 1) {
      await new Promise(resolve => setImmediate(resolve));
      gc();
    }
    expect(ref.deref()).toBeUndefined();
  });
});

/** A minimal valid value for a JSON Schema: required fields only, the first choice of each enum. */
function sampleOf(schema: Record<string, unknown>): unknown {
  if (Array.isArray(schema.enum)) return schema.enum[0];
  if (Array.isArray(schema.anyOf)) return sampleOf(schema.anyOf[0] as Record<string, unknown>);
  switch (schema.type) {
    case 'string': {
      const pattern = String(schema.pattern ?? '');
      if (pattern.includes('\d{4}')) return '2026-01-05';
      if (pattern.includes('[A-Z]{3}')) return 'DKK';
      if (pattern.includes('[a-zA-Z]{2}')) return 'da';
      return '1';
    }
    case 'number':
    case 'integer':
      return 1;
    case 'boolean':
      return false;
    case 'array':
      return Array.from({ length: Math.max(1, Number(schema.minItems ?? 1)) }, () => sampleOf(schema.items as Record<string, unknown>));
    case 'object': {
      const properties = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
      const required = (schema.required ?? []) as string[];
      return Object.fromEntries(required.map(name => [name, sampleOf(properties[name]!)]));
    }
    default:
      return '1';
  }
}

/** Sample input per tool, used to check each tool's declared upstream requests. */
const SAMPLE_OVERRIDES: Record<string, GatewayJsonObject> = {
  // A row must change something.
  set_prices_and_stock_limits: { items: [{ number: '1', sales_price: 149 }] },
  // A line change must change something.
  update_receipt_line: { number: '1', lineId: '1', quantity: 2 },
  update_shipment_line: { id: '1', lineId: '1', quantity: 2 },
  update_order_line: { number: '1', lineId: '1', quantity: 2 },
  update_purchase_order_line: { number: '1', lineId: '1', quantity: 2 },
  update_customer_invoice_line: { number: '1', lineId: '1', quantity: 2 },
};

function sampleInput(entry: (typeof rackbeatToolCatalog)[number]): GatewayJsonObject {
  return SAMPLE_OVERRIDES[entry.name] ?? (sampleOf(entry.inputSchema as Record<string, unknown>) as GatewayJsonObject);
}

describe('tool catalog', () => {
  it('lists every registered tool, matching the gateway definitions', async () => {
    expect(rackbeatToolCatalog.map(entry => entry.name)).toEqual(rackbeatGatewayTools.map(tool => tool.name));
    for (const entry of rackbeatToolCatalog) {
      const { upstream, broad, ...definition } = entry;
      expect(typeof broad).toBe('boolean');
      if (broad) expect(entry.riskLevel).toBe('read');
      expect(definition).toEqual(rackbeatGatewayTools.find(tool => tool.name === entry.name));
      expect(upstream.length).toBeGreaterThan(0);
      for (const operation of upstream) {
        expect(operation.access === 'read' ? operation.method === 'GET' : true).toBe(true);
        if (entry.riskLevel === 'read') {
          expect(operation.access).toBe('read');
        }
      }
    }

    const { mcpClient } = await connect();
    const { tools } = await mcpClient.listTools();
    expect(tools.map(tool => tool.name).sort()).toEqual(
      rackbeatToolCatalog.map(entry => `rackbeat_${entry.name}`).sort(),
    );
    for (const tool of tools) {
      const entry = rackbeatToolCatalog.find(e => `rackbeat_${e.name}` === tool.name)!;
      expect(entry.title).toBe(tool.title);
      expect(entry.description).toBe(tool.description);
      expect(Object.keys(entry.inputSchema.properties as object).sort()).toEqual(
        Object.keys(tool.inputSchema.properties ?? {}).sort(),
      );
    }
  });

  it('is deeply frozen', () => {
    expect(Object.isFrozen(rackbeatToolCatalog)).toBe(true);
    const visit = (value: unknown) => {
      if (typeof value === 'object' && value !== null) {
        expect(Object.isFrozen(value)).toBe(true);
        Object.values(value).forEach(visit);
      }
    };
    visit(rackbeatToolCatalog);
    expect(() => {
      (rackbeatToolCatalog[0] as { name: string }).name = 'changed';
    }).toThrow(TypeError);
  });

  it('declares exactly the upstream requests each tool makes', async () => {
    process.env.RACKBEAT_ENABLE_WRITES = 'true';
    // One gateway for all tools (making one per tool, with its key check, took most of the time); the calls are
    // cleared between tools.
    // A record that is still a draft, for the tools that check that before they delete, and a document that is not
    // yet marked, for the line tools.
    const fetchImpl = vi.fn(async () => Response.json({ ok: true, is_booked: false, is_sent: false, is_received: false, is_shipped: false, is_invoiced: false, is_cancelled: false, is_archived: false, total: 0 }));
    const gw = createRackbeatGateway({ apiKey: KEY_A, baseUrl: BASE, fetchImpl: fetchImpl as unknown as typeof fetch });
    for (const entry of rackbeatToolCatalog) {
      const input = sampleInput(entry);
      fetchImpl.mockClear();
      const result = await gw.callTool(entry.name, input!);
      expect(result.isError, `${entry.name}: ${texts(result).join(' ')}`).toBeUndefined();

      const declared = entry.upstream.map(op => ({
        method: op.method,
        path: op.path.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(String(input![name] ?? '1'))),
      }));
      const made = (fetchImpl.mock.calls as unknown as Array<[string, RequestInit]>).map(([url, init]) => ({
        method: init.method,
        path: new URL(url).pathname.slice(new URL(BASE).pathname.length),
      }));
      for (const request of made) {
        expect(declared, `${entry.name} made ${request.method} ${request.path}`).toContainEqual(request);
      }
    }
    // A call per tool, over a hundred tools: more than the default 5 s on a slow runner.
  }, 30_000);
});
