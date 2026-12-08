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
}

/**
 * Refuses unless the record is a draft: not booked, not sent and not cancelled. Deleting a booked or sent document
 * deletes something with history, which this server never does.
 */
export function requireDraft(check: DraftCheck) {
  return async (client: UpstreamClient, input: Record<string, unknown>): Promise<void> => {
    const record = unwrap(nestedFailuresAsStatus(await client.get(fillPath(check.path, input))), check.key);
    const flags = [
      'is_booked',
      'is_sent',
      'is_accepted',
      'is_rejected',
      'is_cancelled',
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
    if (typeof record[check.statusFlag ?? 'is_booked'] !== 'boolean') {
      throw new NotSentError(`Rackbeat did not say whether the ${check.what} is a draft, so it was not deleted. Nothing was changed.`);
    }
    if (flags.some(flag => record[flag] === true)) {
      throw new NotSentError(
        `The ${check.what} is booked or sent, so it has history and is not deleted. ${check.instead} Nothing was changed.`,
      );
    }
  };
}

export function draftRead(check: DraftCheck): UpstreamOperation {
  return { access: 'read', method: 'GET', path: check.path };
}
