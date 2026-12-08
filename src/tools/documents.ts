import { z } from 'zod/v4';
import { WRITE_TOOL_ANNOTATIONS } from '../rackbeat/annotations.js';
import type { UpstreamClient } from '../rackbeat/client.js';
import { nestedFailuresAsStatus } from '../errors.js';
import type { FunctionId } from '../functions.js';
import { defined } from '../rackbeat/resources.js';
import { defineTool, type ToolDefinition } from './define.js';
import { withMail } from './factory.js';

export interface CreateDocumentSpec {
  name: string;
  title: string;
  description: string;
  /** Creates the document booked. */
  path: string;
  /** Creates it as a draft. */
  draftPath: string;
  body: z.ZodRawShape;
  summary: string;
  functions: readonly FunctionId[];
}

/**
 * Create a document (offer, order, invoice, purchase order) as a draft, or booked at once. A draft is the default:
 * it can be checked, changed and deleted in Rackbeat before it is booked.
 */
export function createDocumentTool(spec: CreateDocumentSpec): ToolDefinition {
  return defineTool({
    name: `rackbeat_${spec.name}`,
    title: `${spec.title} (Rackbeat)`,
    description: `${spec.description} Created as a draft unless draft is false.`,
    inputShape: {
      ...spec.body,
      draft: z.boolean().optional().describe('Create it as a draft (default true). false books it at once.'),
      sendMail: z.boolean().optional().describe('When booked at once: also e-mail it to the address on the record. Default false.'),
    },
    annotations: WRITE_TOOL_ANNOTATIONS,
    returnsUpstreamContent: true,
    summary: spec.summary,
    upstream: [
      { access: 'write', method: 'POST', path: spec.draftPath },
      { access: 'write', method: 'POST', path: spec.path },
    ],
    functions: spec.functions,
    handler: async (client: UpstreamClient, input: Record<string, unknown>) => {
      const { draft, ...fields } = input;
      if (draft !== false) {
        const { sendMail: _ignored, ...body } = fields;
        return nestedFailuresAsStatus(await client.post(spec.draftPath, defined(body)));
      }
      return nestedFailuresAsStatus(await client.post(spec.path, withMail(defined(fields))));
    },
  });
}
