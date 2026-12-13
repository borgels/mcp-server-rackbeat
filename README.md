# mcp-server-rackbeat

A [Model Context Protocol](https://modelcontextprotocol.io) server for [Rackbeat](https://rackbeat.com), the cloud inventory and ERP system for wholesale, webshops and small production companies. It lets Claude, or any other MCP-capable assistant, answer questions about stock, orders, purchasing and production, and, when changes are turned on, do the everyday work in the warehouse, purchasing, sales and the office: offers, orders, shipments, invoices, purchase orders, goods receipts, production and stock counts.

> This is an independent, unofficial project. It is not developed, endorsed or supported by Rackbeat. It uses only Rackbeat's public REST API ([developer.rackbeat.com](https://developer.rackbeat.com)).

- **Read-only by default.** Changes run only when you turn them on.
- **Only drafts are deleted**, checked on the record right before. A booked document is cancelled or credited instead. Settings are not changed, and a supplier's bank details are never shown or sent.
- **Built to be run for others.** The API key is kept out of errors, logs and the audit log, nothing Rackbeat answers is stored, and a host can embed the tools.

## What you can ask

The answers below are shortened. The company, customers, suppliers and numbers are made up.

**"What should we reorder this week, and from whom?"**
> 14 items are below their minimum stock. From Fjord Packaging: 6 items, about 18,400.00 in total. From Nordic Tools: 5 items. 3 items have no default supplier yet.

Uses `rackbeat_get_reorder_suggestion`. The suggestion comes with lines ready for `rackbeat_create_purchase_order`.

**"Which orders can we ship in full today?"**
> 9 of 12 open orders can ship in full. Order 10433 for Harbour Café waits for 40 units of item 2201, due on a purchase order on Thursday.

Uses `rackbeat_get_delivery_status`.

**"Ship order 10421 and send the invoice."**
> Order 10421 is shipped and stock is drawn. Invoice 20188 for 6,250.00 is created as a draft for you to check and book.

Uses `rackbeat_ship_order` and `rackbeat_create_invoice_from_order`.

**"Does the invoice from Fjord Packaging match what we ordered and received?"**
> Two lines differ: item 3105 is invoiced 120 but only 100 were received, and item 3110 is invoiced at 14.50 instead of 13.90.

Uses `rackbeat_check_supplier_invoice`.

**"The delivery for purchase order 7012 has arrived in full. Put it in stock."**
> Goods receipt 9031 for purchase order 7012 is created and marked received: 8 lines, 640 units, are in stock.

Uses `rackbeat_create_goods_receipt` with `receive: true`. For a part delivery, the receipt's lines are changed with `rackbeat_update_receipt_line` before it is marked received.

**"Write off 6 damaged units of item 1007 on shelf A-12."**
> A stock adjustment of −6 on item 1007, shelf A-12, reason Damaged, is registered.

Uses `rackbeat_create_stock_adjustments`.

**"What did we sell to customer group Retail last month, and at what profit?"**
> 48 orders for 312,900.00, with a profit of 96,400.00 (30.8 %).

Uses `rackbeat_get_order_revenue`.

## Tools

| Area | What the assistant can do |
|---|---|
| Products and stock | Find products and stock per location, stock status, batches and serial numbers, reorder list and suggestions, goods on their way; create and update products and bills of materials, set prices and minimum stock for many products at once |
| Customers and suppliers | Read and keep customers, contacts, suppliers and their prices; notes |
| Sales | Offers, orders, shipments (picking, part deliveries), customer invoices and credit notes; book and e-mail them; delete drafts |
| Purchasing | Purchase orders, approval, goods receipts, supplier invoices and invoice control; book them; delete drafts |
| Production | Production orders, missing components, registering what was produced |
| Inventory | Stock adjustments, moves between locations, stock counts, transport between warehouses, the item ledger |
| Reports | Stock valuation, sales against budget, batches and counts, revenue and profit on orders (by order date) |

Every tool, with what it refuses and what is not covered yet, is in [docs/tools.md](docs/tools.md).

## Quick start

Requires Node.js 22 or later and an API key for a Rackbeat account, made by an administrator under **Company settings > API** ([details](docs/configuration.md#access-to-rackbeat)). The package is not on npm. From the next release on, each [GitHub release](https://github.com/borgels/mcp-server-rackbeat/releases) has the package tarball attached; install it with (replace `X.Y.Z` with the release's version):

```bash
npm install -g https://github.com/borgels/mcp-server-rackbeat/releases/download/vX.Y.Z/mcp-server-rackbeat-X.Y.Z.tgz
```

This puts the `mcp-server-rackbeat` command (the stdio server) on your PATH. Until a release has the tarball, or to run your own changes, build from source:

```bash
git clone https://github.com/borgels/mcp-server-rackbeat.git
cd mcp-server-rackbeat
npm ci
npm run build
# the stdio server is then: node dist/transports/stdio.js
```

Claude Code:

```bash
claude mcp add rackbeat \
  --env RACKBEAT_API_KEY=<key> --env RACKBEAT_BASE_URL=<base url> \
  -- mcp-server-rackbeat
```

Claude Desktop (`claude_desktop_config.json`), or any client that launches stdio servers:

```json
{
  "mcpServers": {
    "rackbeat": {
      "command": "mcp-server-rackbeat",
      "env": {
        "RACKBEAT_API_KEY": "<key>"
      }
    }
  }
}
```

From a source checkout, use `"command": "node"` with `"args": ["/path/to/mcp-server-rackbeat/dist/transports/stdio.js"]` instead. Add `RACKBEAT_ENABLE_WRITES=true` to allow changes. A Docker image that serves HTTP is described in [docs/configuration.md](docs/configuration.md#docker-and-http).

## Configuration

All settings, the HTTP transport and the Docker image are in [docs/configuration.md](docs/configuration.md).

## Embedding (`./gateway`)

A host application can run the same tools in-process, with its own policy and audit sink per tenant. See [docs/embedding.md](docs/embedding.md).

## Security model

- Every caller acts with the rights of one Rackbeat API key. Limit the key to the areas it needs, and put per-user access control in a gateway in front of the server.
- The API key is sent only to Rackbeat, and is redacted from errors, logs and the audit log.
- Nothing Rackbeat answers is stored, not even briefly in memory between calls. The audit log holds numbers, flags and counts, never names, e-mail addresses or free text.
- Text from Rackbeat is treated as data, not as instructions.

The full security model is in [docs/security.md](docs/security.md). Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## Threat model

What the server guarantees about the API key, and what it does not, is in [docs/security.md](docs/security.md#threat-model).

## Development

Commands, the conformance test and the project layout are in [docs/development.md](docs/development.md). See also [CONTRIBUTING.md](CONTRIBUTING.md).

## Releasing

How a version is tagged and released is in [docs/development.md](docs/development.md#releasing).

## Documentation

- [docs/tools.md](docs/tools.md): every tool, what is deleted and what is never touched, and what is not covered yet.
- [docs/configuration.md](docs/configuration.md): access to Rackbeat, all settings, Docker and HTTP.
- [docs/security.md](docs/security.md): data, security model and threat model.
- [docs/embedding.md](docs/embedding.md): running the tools inside your own application (`./gateway`).
- [docs/development.md](docs/development.md): development, project layout and releasing.
- [CHANGELOG.md](CHANGELOG.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## License

The code is source-available under the [Functional Source License, Version 1.1, ALv2 Future License](LICENSE) (FSL-1.1-ALv2).

In plain words:

- **Allowed:** reading the code, running it, changing it, using it inside your own organisation (also commercially), using it for non-commercial education and research, and contributing changes back.
- **Not allowed:** making it, or something built from it, available to others as a commercial product or service that competes with it, for example a hosted service with the same functionality.
- **Becomes Apache-2.0:** each version is also licensed under the Apache License 2.0 from two years after it is released.

The terms in [LICENSE](LICENSE) are what apply; this summary does not replace them.
