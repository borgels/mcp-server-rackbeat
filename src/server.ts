import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { RackbeatClient, type RackbeatClientOptions } from './rackbeat/client.js';
import { registerTools } from './tools/rackbeat.js';
import { PACKAGE_VERSION } from './version.js';

export interface CreateServerOptions {
  client?: RackbeatClient;
  clientOptions?: RackbeatClientOptions;
}

let defaultClient: RackbeatClient | undefined;

/**
 * Process-wide client built from the environment. Sharing it means the
 * outbound concurrency limit applies across all sessions, also when a server
 * instance is created per HTTP request.
 */
export function getDefaultClient(): RackbeatClient {
  defaultClient ??= new RackbeatClient();
  return defaultClient;
}

export function createServer(options: CreateServerOptions = {}): McpServer {
  const server = new McpServer({
    name: 'rackbeat',
    version: PACKAGE_VERSION,
  });

  const client =
    options.client ?? (options.clientOptions ? new RackbeatClient(options.clientOptions) : getDefaultClient());
  registerTools(server, client);

  return server;
}
