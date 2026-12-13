import { createHash, randomUUID } from 'node:crypto';
import { accessSync, constants, statSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { RackbeatHttpError, formatUnknownError, redactDeep, redactSecrets, type Redactor, type SecretRedactor } from '../errors.js';
import { STDERR_WITHHELD, withheldAuditRecord } from '../fallbacks.js';
import { leaksSecret } from '../key-admission.js';
import { ConfigError, readEnvString } from '../config-env.js';
import { currentInstancePolicy, currentRedactor } from './policy.js';

export interface AuditEvent {
  /** Shared by all events of one tool call (start/finish/error). */
  requestId: string;
  tool: string;
  /** Caller identity supplied by an embedding host, when available. */
  caller?: string;
  action: 'start' | 'finish' | 'error' | 'policy_denied' | 'rejected';
  target?: Record<string, unknown>;
  status?: string;
  reason?: string;
  error?: unknown;
  durationMs?: number;
}

const MAX_AUDIT_MESSAGE_LENGTH = 200;

/**
 * Error summary for the audit log: the HTTP status, or this server's own
 * message, redacted before it is shortened. Nothing the upstream controls
 * (body, error code, message) is logged: it can quote input or part of the key.
 */
export function auditErrorSummary(
  error: unknown,
  redactor?: Redactor,
): { httpStatus?: number; message: string } {
  if (error instanceof RackbeatHttpError) {
    return {
      httpStatus: error.status,
      message: `Rackbeat API request failed with HTTP ${error.status}`,
    };
  }
  const message = formatUnknownError(error, redactor);
  return {
    message: message.length > MAX_AUDIT_MESSAGE_LENGTH ? `${message.slice(0, MAX_AUDIT_MESSAGE_LENGTH)}…` : message,
  };
}

export function newRequestId(): string {
  return randomUUID();
}

/**
 * Startup check: when RACKBEAT_AUDIT_LOG is set, its directory must exist and
 * be writable (and the file, if it exists, writable), so a typo fails at
 * startup rather than refusing every write tool call later.
 */
export function assertAuditLogWritable(): void {
  const auditPath = readEnvString('RACKBEAT_AUDIT_LOG');
  if (!auditPath) {
    return;
  }
  try {
    const existing = statSync(auditPath, { throwIfNoEntry: false });
    accessSync(existing ? auditPath : dirname(auditPath), constants.W_OK);
  } catch {
    throw new ConfigError('RACKBEAT_AUDIT_LOG is not writable.');
  }
}

/**
 * Append one JSON line to RACKBEAT_AUDIT_LOG (no-op when unset). Under a
 * host's InstancePolicy the record goes to the policy's `audit` sink instead
 * (no-op without one), and RACKBEAT_AUDIT_LOG is not read.
 *
 * By default a failing audit sink is reported on stderr and does not change
 * the tool result: after a call has run, surfacing an error would invite a
 * retry and a duplicate write. With `required: true` (used for the event
 * written before a write tool runs) the failure is thrown instead, so no
 * write happens without an audit record. `redactor` is the redactor of the
 * instance that ran the call.
 */
export async function writeAuditEvent(
  event: AuditEvent,
  options: { required?: boolean; redactor?: SecretRedactor } = {},
): Promise<void> {
  const hosted = currentInstancePolicy();
  const sink = hosted?.audit;
  const auditPath = hosted ? undefined : readEnvString('RACKBEAT_AUDIT_LOG');
  if (!sink && !auditPath) {
    return;
  }
  // One redactor for the record and for every failure message: the caller's, else the call scope's. A record and a
  // log line never go back to the caller, so here every piece of a secret is redacted too (forRecords).
  const own = options.redactor ?? currentRedactor();
  const redactor = own?.forRecords;
  // The sink check (src/key-admission.ts), on each record and line in its final form.
  const leaks = (value: unknown) => redactor !== undefined && leaksSecret(value, redactor);
  const stderrLine = (line: string) => process.stderr.write(`${leaks(line) ? STDERR_WITHHELD : line}\n`);

  try {
    const record = {
      timestamp: new Date().toISOString(),
      requestId: event.requestId,
      tool: event.tool,
      caller: event.caller,
      action: event.action,
      target: event.target,
      status: event.status,
      durationMs: event.durationMs,
      reason: event.reason,
      ...(event.error === undefined ? {} : errorFields(auditErrorSummary(event.error, redactor))),
    };

    // Every value in the record, keys and numbers included, with the instance's secrets redacted (the shared
    // redactDeep): a key can reach the record through a tool name, an input field, the caller or a reason.
    const safe = redactDeep(record, redactor) as Record<string, unknown>;
    if (sink) {
      // A copy through JSON: the sink gets plain data, not an object the server keeps.
      const copy = JSON.parse(JSON.stringify(safe)) as Record<string, unknown>;
      await sink(leaks(copy) ? withheldAuditRecord() : copy);
    } else if (auditPath) {
      const line = JSON.stringify(safe);
      await appendFile(auditPath, `${leaks(line) ? JSON.stringify(withheldAuditRecord()) : line}\n`, 'utf8');
    }
  } catch (error) {
    if (options.required) {
      // Details (path, OS error) go to stderr only, not to the caller.
      const tool = formatUnknownError(event.tool, redactor);
      // The whole line, prefix included, through the redactor and then the sink check.
      stderrLine(redactSecrets(`[rackbeat-mcp] audit log write failed, refusing ${tool}: ${formatUnknownError(error, redactor)}`, redactor));
      // The error goes back to the caller, so the tool's name in it has whole secrets removed only, as in a result.
      throw new Error(`Audit log is not writable on this instance; ${formatUnknownError(event.tool, own)} was not run.`);
    }
    stderrLine(redactSecrets(`[rackbeat-mcp] audit log write failed: ${formatUnknownError(error, redactor)}`, redactor));
  }
}

function errorFields(summary: ReturnType<typeof auditErrorSummary>) {
  return { httpStatus: summary.httpStatus, error: summary.message };
}

/** Identifier fields logged in clear text: they are opaque ids, not secrets. Extend per tool. */
const ID_FIELDS = ['number', 'id', 'sku', 'kind', 'customer_id', 'supplier_id', 'item_id', 'draft', 'book'] as const;

/** Free-text fields are hashed so user-written text does not land in the log. */
const FREE_TEXT_FIELDS = ['search', 'name', 'company_name', 'note', 'reason'] as const;

/** Write payload objects: only their field names are logged. */
const PAYLOAD_FIELDS = ['delivery_address', 'physical'] as const;

/** New prices and stock limits, logged as numbers so a price change can be followed: a number is not personal data. */
const PRICE_FIELDS = ['sales_price', 'recommended_cost_price', 'cost_price', 'purchase_price', 'line_price', 'min_stock', 'min_order'] as const;

/**
 * Fields that set where documents are e-mailed (a customer's invoice, order or offer address, a contact's address and
 * copies, an address on a document). Only that one was changed is logged (`mailChanged: true`), never the address.
 */
const MAIL_FIELDS = ['invoice_email', 'order_email', 'offer_email', 'email', 'contact_email', 'cc_invoice', 'cc_order', 'cc_offer'] as const;

/** Discount fields: the largest discount in percent is logged, so a large discount stands out. */
const DISCOUNT_FIELDS = ['discount_percentage', 'general_discount', 'general_discount_percentage'] as const;

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** The largest discount in percent in the input: on the input itself and on its lines. */
function largestDiscount(value: Record<string, unknown>): number | undefined {
  const rows = [value, ...(Array.isArray(value.lines) ? (value.lines as unknown[]) : [])];
  const discounts = rows.flatMap(row =>
    row && typeof row === 'object' ? DISCOUNT_FIELDS.map(field => (row as Record<string, unknown>)[field]).filter(finite) : [],
  );
  return discounts.length > 0 ? Math.max(...discounts) : undefined;
}

/** Whether the input sets an e-mail address or copy that documents go to. */
function changesMail(value: Record<string, unknown>): boolean {
  const sets = (row: unknown) => !!row && typeof row === 'object' && MAIL_FIELDS.some(field => (row as Record<string, unknown>)[field] !== undefined);
  return sets(value) || sets(value.delivery_address) || sets(value.address);
}

/** The new prices of the rows of a batch (set_prices_and_stock_limits), each with its number; rows without a price are left out. */
function rowPrices(items: unknown): Array<Record<string, unknown>> | undefined {
  if (!Array.isArray(items)) return undefined;
  const rows = items.flatMap(row => {
    if (!row || typeof row !== 'object') return [];
    const value = row as Record<string, unknown>;
    const prices = Object.fromEntries(PRICE_FIELDS.filter(field => finite(value[field])).map(field => [field, value[field]]));
    return Object.keys(prices).length > 0 ? [{ ...(value.number !== undefined ? { number: value.number } : {}), ...prices }] : [];
  });
  return rows.length > 0 ? rows : undefined;
}

/**
 * Build the audit `target` for a tool input. Values not listed above are not logged. For a write (`write: true`) the
 * new prices, the largest discount and whether an e-mail address documents go to was changed are logged too.
 */
export function auditTarget(input: unknown, options: { write?: boolean } = {}): Record<string, unknown> | undefined {
  if (!input || typeof input !== 'object') {
    return undefined;
  }

  const value = input as Record<string, unknown>;
  const target: Record<string, unknown> = {};

  for (const field of ID_FIELDS) {
    if (value[field] !== undefined) {
      target[field] = value[field];
    }
  }

  for (const field of FREE_TEXT_FIELDS) {
    if (typeof value[field] === 'string' && value[field] !== '') {
      target[`${field}Sha256`] = hashValue(value[field] as string);
    }
  }

  for (const field of PAYLOAD_FIELDS) {
    const payload = value[field];
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      target[`${field}Fields`] = Object.keys(payload).sort();
    }
  }

  if (options.write) {
    for (const field of PRICE_FIELDS) {
      if (finite(value[field])) {
        target[field] = value[field];
      }
    }
    const prices = rowPrices(value.items);
    if (prices) {
      target.itemPrices = prices;
    }
    const discount = largestDiscount(value);
    if (discount !== undefined) {
      target.largestDiscountPercentage = discount;
    }
    if (changesMail(value)) {
      target.mailChanged = true;
    }
  }

  // Lines are counted, never logged.
  if (Array.isArray(value.lines)) {
    target.lines = value.lines.length;
  }

  return target;
}

function hashValue(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
