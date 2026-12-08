import { z } from 'zod/v4';
import { DESTRUCTIVE_TOOL_ANNOTATIONS, READ_TOOL_ANNOTATIONS, WRITE_TOOL_ANNOTATIONS } from '../rackbeat/annotations.js';
import type { QueryValue, UpstreamClient } from '../rackbeat/client.js';
import { nestedFailuresAsStatus } from '../errors.js';
import type { FunctionId } from '../functions.js';
import { defined, fillPath, numberSchema, pageShape, pathParams, readList, readOne, type PageInput } from '../rackbeat/resources.js';
import { defineTool, type ToolDefinition, type UpstreamOperation } from './define.js';

/**
 * Small builders for the tools that are a plain call to one Rackbeat endpoint: a list, a get, and a change. A tool
 * that needs more (a check before a delete, a fixed answer form, a batch) is written out with defineTool.
 */

/** One filter of a list tool: its input schema and the query parameter(s) it becomes. */
export interface ListFilter {
  schema: z.ZodType;
  /** The query parameter, or a function giving several. */
  param: string | ((value: never) => Record<string, QueryValue>);
}

export const filters = {
  search: { schema: z.string().trim().min(1).max(200).optional().describe('Free-text search, as in the search field in Rackbeat.'), param: 'search' },
  updatedFrom: { schema: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('Only records changed on or after this date (YYYY-MM-DD).'), param: (value: string) => ({ updated_at_from: `${value} 00:00:00` }) },
  bool: (param: string, describe: string): ListFilter => ({ schema: z.boolean().optional().describe(describe), param }),
  date: (param: string, describe: string, end = false): ListFilter => ({
    schema: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe(`${describe} (YYYY-MM-DD).`),
    param: (value: string) => ({ [param]: `${value} ${end ? '23:59:59' : '00:00:00'}` }),
  }),
  text: (param: string, describe: string): ListFilter => ({ schema: z.string().trim().min(1).max(200).optional().describe(describe), param }),
  number: (param: string, describe: string): ListFilter => ({ schema: numberSchema.optional().describe(describe), param }),
} satisfies Record<string, ListFilter | ((...args: never[]) => ListFilter)>;

function queryOf(spec: Record<string, ListFilter>, input: Record<string, unknown>): Record<string, QueryValue> {
  const query: Record<string, QueryValue> = {};
  for (const [name, filter] of Object.entries(spec)) {
    const value = input[name];
    if (value === undefined) continue;
    if (typeof filter.param === 'string') query[filter.param] = value as QueryValue;
    else Object.assign(query, (filter.param as (value: unknown) => Record<string, QueryValue>)(value));
  }
  return query;
}

const segmentDescription = (name: string): string =>
  name === 'number' ? 'Number of the record, as shown in Rackbeat.' : `Number of the ${name.replace(/Number$/, '').replace(/([A-Z])/g, ' $1').toLowerCase().trim()}, as shown in Rackbeat.`;

function segmentShape(path: string, describe: Record<string, string> = {}): Record<string, z.ZodType> {
  return Object.fromEntries(pathParams(path).map(name => [name, numberSchema.describe(describe[name] ?? segmentDescription(name))]));
}

export interface ListSpec {
  name: string;
  title: string;
  description: string;
  path: string;
  summary: string;
  filters?: Record<string, ListFilter>;
  /** Descriptions of the path's `{name}` segments, when the default is not clear enough. */
  segments?: Record<string, string>;
  broad?: boolean;
}

/** A list tool: GET on a collection with Rackbeat's paging, field selection and the given filters. */
export function listTool(spec: ListSpec): ToolDefinition {
  const filterShape = Object.fromEntries(Object.entries(spec.filters ?? {}).map(([name, filter]) => [name, filter.schema]));
  return defineTool({
    name: `rackbeat_${spec.name}`,
    title: `${spec.title} (Rackbeat)`,
    description: `${spec.description} Paged: give page and limit for more; the answer has total and pages.`,
    inputShape: { ...segmentShape(spec.path, spec.segments), ...filterShape, ...pageShape },
    annotations: READ_TOOL_ANNOTATIONS,
    returnsUpstreamContent: true,
    summary: spec.summary,
    upstream: [{ access: 'read', method: 'GET', path: spec.path }],
    functions: [],
    ...(spec.broad ? { broad: true } : {}),
    handler: async (client: UpstreamClient, input: Record<string, unknown>) =>
      readList(client, fillPath(spec.path, input), input as PageInput, queryOf(spec.filters ?? {}, input)),
  });
}

export interface GetSpec {
  name: string;
  title: string;
  description: string;
  path: string;
  summary: string;
  segments?: Record<string, string>;
}

/** A get tool: GET on one record named by the path's segments, with optional field selection. */
export function getTool(spec: GetSpec): ToolDefinition {
  return defineTool({
    name: `rackbeat_${spec.name}`,
    title: `${spec.title} (Rackbeat)`,
    description: spec.description,
    inputShape: { ...segmentShape(spec.path, spec.segments), fields: pageShape.fields },
    annotations: READ_TOOL_ANNOTATIONS,
    returnsUpstreamContent: true,
    summary: spec.summary,
    upstream: [{ access: 'read', method: 'GET', path: spec.path }],
    functions: [],
    handler: async (client: UpstreamClient, input: Record<string, unknown>) =>
      readOne(client, fillPath(spec.path, input), input.fields as string | undefined),
  });
}

export interface ChangeSpec {
  name: string;
  title: string;
  description: string;
  method: 'POST' | 'PUT' | 'DELETE';
  path: string;
  summary: string;
  /** The body's fields, in Rackbeat's names. Every field of the input that is not a path segment is sent. */
  body?: z.ZodRawShape;
  segments?: Record<string, string>;
  destructive?: boolean;
  functions: readonly FunctionId[];
  /** Turns the body fields of the input into the body sent. Default: the fields as given. */
  toBody?: (fields: Record<string, unknown>) => Record<string, unknown>;
  /** More requests the handler may make (see `before`). */
  extraUpstream?: readonly UpstreamOperation[];
  /** A check before anything is written: throws our own fixed text to refuse. */
  before?: (client: UpstreamClient, input: Record<string, unknown>) => Promise<void>;
}

/** A change: one POST, PUT or DELETE. */
export function changeTool(spec: ChangeSpec): ToolDefinition {
  const segments = pathParams(spec.path);
  return defineTool({
    name: `rackbeat_${spec.name}`,
    title: `${spec.title} (Rackbeat)`,
    description: spec.description,
    inputShape: { ...segmentShape(spec.path, spec.segments), ...(spec.body ?? {}) },
    annotations: spec.destructive ? DESTRUCTIVE_TOOL_ANNOTATIONS : WRITE_TOOL_ANNOTATIONS,
    returnsUpstreamContent: true,
    summary: spec.summary,
    upstream: [...(spec.extraUpstream ?? []), { access: 'write', method: spec.method, path: spec.path }],
    functions: spec.functions,
    handler: async (client: UpstreamClient, input: Record<string, unknown>) => {
      await spec.before?.(client, input);
      const path = fillPath(spec.path, input);
      const fields = defined(Object.fromEntries(Object.entries(input).filter(([key]) => !segments.includes(key))));
      const body = spec.toBody ? spec.toBody(fields) : fields;
      const answer =
        spec.method === 'DELETE'
          ? await client.delete(path)
          : spec.method === 'PUT'
            ? await client.put(path, body)
            : await client.post(path, body);
      return nestedFailuresAsStatus(answer ?? { ok: true });
    },
  });
}

/** `mail.send` as Rackbeat takes it, from a `sendMail` flag. */
export function withMail(fields: Record<string, unknown>): Record<string, unknown> {
  const { sendMail, ...rest } = fields;
  return sendMail === undefined ? rest : { ...rest, mail: { send: sendMail === true } };
}

export const sendMailField = z
  .boolean()
  .optional()
  .describe('Also e-mail the document to the e-mail address on the record, with the layout set up in Rackbeat. Default false.');
