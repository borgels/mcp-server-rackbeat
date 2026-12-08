import type { UpstreamClient } from './client.js';
import { fillPath, unwrap } from './resources.js';
import { nestedFailuresAsStatus } from '../errors.js';
import type { UpstreamOperation } from '../tools/define.js';

/**
 * Checks this server makes right before a change, when Rackbeat itself would allow more than the change should do.
 * Each refusal is our own fixed text; nothing has been written when one is thrown.
 */

export class NotSentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotSentError';
  }
}

/** A list under a record that is empty for a record that has never been used: shipments of an order, receipts of a purchase order. */
export interface HistoryList {
  /** GET path of the list, with the same segments as the change. */
  path: string;
  /** The key Rackbeat puts the rows under (`order_shipments`). */
  key: string;
}

export interface DraftCheck {
  /** GET path of the record, with the same segments as the change. */
  path: string;
  /** The key Rackbeat wraps the record in (`order`, `customer_invoice`). */
  key: string;
  /** What the record is, for the refusal ("order"). */
  what: string;
  /** What to do instead, for the refusal. */
  instead: string;
  /** The flag Rackbeat always gives on this record, to tell an answer about it from one that is not. Default is_booked. */
  statusFlag?: string;
  /** Lists that must be empty: a row in one is something the record has led to (a shipment, a goods receipt). */
  history?: readonly HistoryList[];
}

/** Status flags that mean the record is, or once was, more than a draft. */
const STATUS_FLAGS = [
  'is_booked',
  'is_sent',
  'is_mailed',
  'is_emailed',
  'is_accepted',
  'is_rejected',
  'is_approved',
  'is_cancelled',
  'is_archived',
  'is_credited',
  'is_invoiced',
  'is_partly_invoiced',
  'is_shipped',
  'is_partly_shipped',
  'is_received',
  'is_partly_received',
  'is_purchased',
  'is_partly_purchased',
  'is_produced',
  'is_partly_produced',
];

/** A flag of the same kind under a name Rackbeat may add later (is_partly_credited, is_sent_by_mail). */
const STATUS_FLAG_PATTERN = /^is_(partly_)?(booked|sent|mailed|emailed|accepted|rejected|approved|cancell?ed|archived|credited|invoiced|shipped|received|purchased|produced)(_|$)/;

/**
 * A field that records when or by whom something happened to the record: booked_at, booked_by, approved_by,
 * sent_at, mailed_at, received_at, delivered_at. It can stay set on a record that is a draft again (a reopened
 * order), so a value here is history even when every flag is false.
 */
const HISTORY_FIELD_PATTERN = /(^|_)(booked|sent|mailed|emailed|approved|accepted|rejected|received|delivered|shipped|invoiced|cancell?ed|archived|credited)(_at|_by|_date)$/;

/** Fields that name records made from this one (credit notes of an invoice). */
const RELATED_FIELDS = ['related_invoice_numbers', 'credit_notes', 'creditnotes'];

/** Whether a value says something happened: anything but null, false, an empty text, 0, an empty list or an empty object. */
function isSet(value: unknown): boolean {
  if (value === null || value === undefined || value === false || value === 0) return false;
  if (typeof value === 'string') return value.trim() !== '' && !/^0000-00-00/.test(value.trim());
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.values(value as Record<string, unknown>).some(isSet);
  return true;
}

/** The field that shows the record has been more than a draft, or undefined when nothing says so. */
export function historyOf(record: Record<string, unknown>): string | undefined {
  for (const [field, value] of Object.entries(record)) {
    if ((STATUS_FLAGS.includes(field) || STATUS_FLAG_PATTERN.test(field)) && value === true) return field;
    if (HISTORY_FIELD_PATTERN.test(field) && isSet(value)) return field;
    if (RELATED_FIELDS.includes(field) && isSet(value)) return field;
  }
  return undefined;
}

/** The number of rows in a list answer, or undefined when the answer does not say. */
function rowCount(answer: unknown, key: string): number | undefined {
  const outer = answer && typeof answer === 'object' && !Array.isArray(answer) ? (answer as Record<string, unknown>) : undefined;
  if (!outer) return undefined;
  const rows = outer[key];
  if (Array.isArray(rows) && rows.length > 0) return rows.length;
  if (typeof outer.total === 'number' && Number.isFinite(outer.total)) return outer.total;
  return Array.isArray(rows) ? rows.length : undefined;
}

/**
 * Refuses unless the record is a draft that has never been anything else: not booked, sent, mailed, approved,
 * shipped, received, invoiced or cancelled now, no field saying it once was (booked_at, booked_by, approved_by and
 * the like, which can stay when a record is reopened), and nothing made from it (a shipment, a goods receipt, a
 * credit note). When Rackbeat's answer does not settle it, the record is not deleted: refusing is safer than
 * guessing. Deleting a booked or sent document deletes something with history, which this server never does, also
 * after it has been reopened.
 */
export function requireDraft(check: DraftCheck) {
  return async (client: UpstreamClient, input: Record<string, unknown>): Promise<void> => {
    const record = unwrap(nestedFailuresAsStatus(await client.get(fillPath(check.path, input))), check.key);
    if (typeof record[check.statusFlag ?? 'is_booked'] !== 'boolean') {
      throw new NotSentError(`Rackbeat did not say whether the ${check.what} is a draft, so it was not deleted. Nothing was changed.`);
    }
    const refused = (): NotSentError =>
      new NotSentError(
        `The ${check.what} has been booked, sent or used before, so it has history and is not deleted, also when it is a draft again. ${check.instead} Nothing was changed.`,
      );
    if (historyOf(record) !== undefined) throw refused();
    for (const list of check.history ?? []) {
      const count = rowCount(nestedFailuresAsStatus(await client.get(fillPath(list.path, input), { limit: 1 })), list.key);
      if (count === undefined) {
        throw new NotSentError(`Rackbeat did not say whether anything has been made from the ${check.what}, so it was not deleted. Nothing was changed.`);
      }
      if (count > 0) throw refused();
    }
  };
}

/** The reads requireDraft makes, for the tool's published upstream list. */
export function draftReads(check: DraftCheck): UpstreamOperation[] {
  return [check.path, ...(check.history ?? []).map(list => list.path)].map(path => ({ access: 'read' as const, method: 'GET' as const, path }));
}
