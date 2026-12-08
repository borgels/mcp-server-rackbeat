import { z } from 'zod/v4';
import { READ_TOOL_ANNOTATIONS } from '../rackbeat/annotations.js';
import type { UpstreamClient } from '../rackbeat/client.js';
import { nestedFailuresAsStatus } from '../errors.js';
import { pageShape, readList, type PageInput } from '../rackbeat/resources.js';
import { defineTool, type ToolDefinition } from './define.js';

/** The account's settings and lists a document refers to, by kind, with the path of each. */
export const SETTINGS_KINDS = {
  item_groups: '/product-groups',
  units: '/units',
  locations: '/locations',
  variations: '/variations',
  discount_groups: '/item-discount-groups',
  customer_groups: '/customer-groups',
  supplier_groups: '/supplier-groups',
  payment_terms: '/payment-terms',
  delivery_terms: '/delivery-terms',
  employees: '/employees',
  currencies: '/currency',
  layouts: '/layouts',
  languages: '/languages',
  adjustment_categories: '/regulation-types',
  custom_fields: '/fields',
  collections: '/collections',
} as const;

type SettingsKind = keyof typeof SETTINGS_KINDS;

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : null;

export const connectionOutputShape = {
  connected: z.literal(true).describe('The key works.'),
  companyName: z.string().nullable().describe('The Rackbeat account the key belongs to.'),
  ready: z.boolean().nullable().describe('Whether the account is set up and ready in Rackbeat.'),
};

export const GENERAL_TOOLS: ToolDefinition[] = [
  defineTool({
    name: 'rackbeat_check_connection',
    title: 'Check Connection (Rackbeat)',
    description:
      'Check that the API key works, and which Rackbeat account it belongs to. Answers in a fixed form; an error says why it failed (key rejected, not allowed, throttled).',
    inputShape: {},
    outputShape: connectionOutputShape,
    annotations: READ_TOOL_ANNOTATIONS,
    returnsUpstreamContent: true,
    summary: 'Checked the connection.',
    upstream: [{ access: 'read', method: 'GET', path: '/self' }],
    functions: [],
    handler: async (client: UpstreamClient) => {
      const answer = nestedFailuresAsStatus(await client.get('/self'));
      const account = (answer as { user_account?: Record<string, unknown> } | null)?.user_account ?? {};
      // The user the key was made by (name, e-mail) is left out: only the account.
      return {
        connected: true as const,
        companyName: text(account.company_name),
        ready: typeof account.is_ready === 'boolean' ? account.is_ready : null,
      };
    },
  }),
  defineTool({
    name: 'rackbeat_list_settings',
    title: 'List Settings and Lists (Rackbeat)',
    description:
      'List one of the account\'s settings or lists that documents refer to by number: item groups, units, locations (warehouses and shelves), variations, discount groups, customer and supplier groups, payment and delivery terms, employees, currencies, layouts, languages, stock adjustment categories, custom fields and collections. Use it to find the numbers a new order, product or customer needs.',
    inputShape: {
      kind: z.enum(Object.keys(SETTINGS_KINDS) as [SettingsKind, ...SettingsKind[]]).describe('Which list.'),
      search: z.string().trim().min(1).max(200).optional().describe('Free-text search.'),
      ...pageShape,
    },
    annotations: READ_TOOL_ANNOTATIONS,
    returnsUpstreamContent: true,
    summary: 'Listed settings.',
    upstream: Object.values(SETTINGS_KINDS).map(path => ({ access: 'read' as const, method: 'GET' as const, path })),
    functions: [],
    handler: async (client: UpstreamClient, input: { kind: SettingsKind; search?: string } & PageInput) =>
      readList(client, SETTINGS_KINDS[input.kind], input, { search: input.search }),
  }),
];
