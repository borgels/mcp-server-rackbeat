import { z } from 'zod/v4';
import { READ_TOOL_ANNOTATIONS } from '../rackbeat/annotations.js';
import type { QueryValue, UpstreamClient } from '../rackbeat/client.js';
import { dateSchema, defined, numberSchema, pageShape, readList, type PageInput } from '../rackbeat/resources.js';
import { defineTool, type ToolDefinition } from './define.js';
import { filters, listTool } from './factory.js';

/**
 * Rackbeat's reports by kind. Not here: the reordering report (get_reorder_list and get_reorder_suggestion read it in
 * a fixed form) and the sales report (/reports/sales requires a `based_on` whose values Rackbeat's reference does not
 * give; get_order_revenue gives revenue, cost and profit per order).
 */
export const REPORT_PATHS = {
  valuation: '/reports/valuation',
  valuation_total: '/reports/valuation/total',
  sales_budget: '/reports/sales-budgetting',
  batches: '/reports/batches',
  batch_counts: '/reports/batch-checking',
  stock_counts: '/reports/checking',
} as const;

type ReportKind = keyof typeof REPORT_PATHS;

export const REPORT_TOOLS: ToolDefinition[] = [
  defineTool({
    name: 'rackbeat_get_report',
    title: 'Get Report (Rackbeat)',
    description:
      "One of Rackbeat's reports: stock valuation (per item, or the total), sales against budget, batches, and stock and batch counts. Filter by date, location, item group and item range where the report takes them. For what to reorder use get_reorder_list or get_reorder_suggestion; for revenue and profit use get_order_revenue.",
    inputShape: {
      kind: z.enum(Object.keys(REPORT_PATHS) as [ReportKind, ...ReportKind[]]).describe('Which report.'),
      dateFrom: dateSchema.optional().describe('From date (YYYY-MM-DD).'),
      dateTo: dateSchema.optional().describe('To date (YYYY-MM-DD); for valuation, the date the stock is valued at.'),
      location: numberSchema.optional().describe('Location number.'),
      groupFrom: numberSchema.optional().describe('Item group number from.'),
      groupTo: numberSchema.optional().describe('Item group number to.'),
      itemFrom: numberSchema.optional().describe('Item number from.'),
      itemTo: numberSchema.optional().describe('Item number to.'),
      excludeEmpty: z.boolean().optional().describe('Leave out items with nothing to report.'),
      ...pageShape,
    },
    annotations: READ_TOOL_ANNOTATIONS,
    returnsUpstreamContent: true,
    summary: 'Fetched report.',
    upstream: Object.values(REPORT_PATHS).map(path => ({ access: 'read' as const, method: 'GET' as const, path })),
    functions: [],
    handler: async (
      client: UpstreamClient,
      input: { kind: ReportKind; dateFrom?: string; dateTo?: string; location?: string; groupFrom?: string; groupTo?: string; itemFrom?: string; itemTo?: string; excludeEmpty?: boolean } & PageInput,
    ) =>
      readList(
        client,
        REPORT_PATHS[input.kind],
        input,
        defined({
          date_from: input.dateFrom,
          date_to: input.dateTo,
          location: input.location,
          group_from: input.groupFrom,
          group_to: input.groupTo,
          item_from: input.itemFrom,
          item_to: input.itemTo,
          exclude_empty: input.excludeEmpty,
        }) as Record<string, QueryValue>,
      ),
  }),
  listTool({
    name: 'get_item_ledger',
    title: 'Get Item Ledger',
    description: 'The ledger of one item: every movement in and out with running stock and value, for a period.',
    path: '/reports/ledger/{number}',
    summary: 'Fetched item ledger.',
    segments: { number: 'Item number.' },
    filters: {
      dateFrom: filters.date('date_from', 'From date'),
      dateTo: filters.date('date_to', 'To date', true),
      includeInitialValues: filters.bool('include_initial_values', 'Include the opening stock and value.'),
    },
  }),
];
