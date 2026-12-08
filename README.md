# mcp-server-rackbeat

A [Model Context Protocol](https://modelcontextprotocol.io) server for [Rackbeat](https://rackbeat.com), the cloud inventory and ERP system for wholesale, webshops and small production companies. It lets an MCP client (Claude or any other MCP-capable assistant) read the products, stock, customers, suppliers, offers, orders, shipments, invoices, purchase orders, goods receipts, production orders and reports of one Rackbeat account and, when enabled, do the everyday work in it: keep products, bills of materials, customers and suppliers, make offers, orders and purchase orders, ship and invoice, receive goods, register production, adjust, count and move stock.

> This is an independent, unofficial project. It is not developed, endorsed or supported by Rackbeat. It uses only Rackbeat's public REST API ([developer.rackbeat.com](https://developer.rackbeat.com)).

- Read-only by default; writes are opt-in per instance. Which writes a person may make is the embedding host's decision; the server covers the API that people in the warehouse, purchasing, sales and the office use every day.
- Deletion is only of drafts that have never been more than that, checked on the record right before the delete: an order, offer, customer invoice, purchase order or supplier invoice that is not booked, sent, approved, shipped, received or invoiced, with no field saying it once was (such as `booked_at` or `approved_by` on a reopened document) and nothing made from it (a shipment, a goods receipt, a credit note). When Rackbeat's answer does not settle it, the record is not deleted. A booked document is cancelled or credited instead. Settings (bank accounts, layouts, currencies, payment and delivery terms, employees, custom fields, webhooks, users) are read only or not touched. Rackbeat moves no money; no tool takes a receiver of money or mail (documents are e-mailed to the address on the customer or supplier; `update_customer` and `add_customer_contact` can change those addresses and copies as everyday customer work, which a host may restrict by role), and a supplier's bank details and payment type are never sent.
- One Rackbeat account per instance, through the account's API key.
- Two transports: stdio for local clients, stateless streamable HTTP for containers and gateways.
- Embeddable: the `./gateway` export exposes the same tools, validation, policy and audit to a host application.

## Tools

| Tool | Purpose |
|---|---|
| `rackbeat_check_connection` | Check that the API key works, and which Rackbeat account it belongs to. |
| `rackbeat_list_settings` | List one of the account's settings or lists that documents refer to by number: item groups, units, locations (warehouses and shelves), variations, discount groups, customer and supplier groups, payment and delivery terms, employees, currencies, layouts, languages, stock adjustment categories, custom fields and collections. |
| `rackbeat_list_products` | List or search products with stock figures (in stock, available, on orders, purchased) and prices. |
| `rackbeat_get_product` | One product with prices, stock figures, group, unit, default supplier and location. |
| `rackbeat_find_product_by_sku` | Find a product, or a variant of one, by its SKU. |
| `rackbeat_get_stock_status` | How many of one item (product or bill of materials) are in stock, available, reserved for sales orders and production, and on purchase orders, against the minimum stock. |
| `rackbeat_list_stock_by_location` | Stock of one product on each location (warehouse, shelf). |
| `rackbeat_get_item_inventory_overview` | Inventory overview of one item (product or bill of materials): stock and expected stock over time. |
| `rackbeat_list_item_activity` | The open documents one item is on: sales orders, purchase orders or production orders. |
| `rackbeat_list_item_tracking` | Batches (with expiry dates) or serial numbers of one item. |
| `rackbeat_list_product_suppliers` | The suppliers of one product, with their prices and product numbers. |
| `rackbeat_get_reorder_list` | What to reorder, from Rackbeat's reordering report: current and expected stock against the minimum, and the default supplier, in a fixed form. |
| `rackbeat_get_reorder_suggestion` | What to buy from each supplier: items to reorder from the whole report, grouped by default supplier, with a suggested quantity and lines ready for `create_purchase_order`. |
| `rackbeat_get_incoming_goods` | What is on its way: open purchase order lines across purchase orders, with the quantity outstanding, expected date and whether it is late. |
| `rackbeat_get_delivery_status` | Can we deliver: unshipped order lines against stock and goods on their way, earliest delivery first, and per order whether it can ship in full. |
| `rackbeat_create_product` *(write)* | Create a product. |
| `rackbeat_update_product` *(write)* | Change a product: name, prices, group, unit, minimum stock, default supplier or location, barred. |
| `rackbeat_set_product_prices` *(write, batch)* | Set sales price, recommended cost price, minimum stock or minimum order on up to 200 products in one call, one request per product. |
| `rackbeat_list_boms` | List or search bills of materials (items produced from other items), with stock figures. |
| `rackbeat_get_bom` | One bill of materials with its stock figures. |
| `rackbeat_list_bom_lines` | The components of one bill of materials, with quantities. |
| `rackbeat_create_bom` *(write)* | Create a bill of materials with its components. |
| `rackbeat_update_bom` *(write)* | Change a bill of materials. |
| `rackbeat_create_batch` *(write)* | Create a batch number on an item with batch control, with an expiry date. |
| `rackbeat_list_customers` | List or search customers. |
| `rackbeat_get_customer` | One customer with addresses, e-mails, terms and group. |
| `rackbeat_list_customer_contacts` | The contact persons of one customer. |
| `rackbeat_list_customer_prices` | Special prices and discounts one customer has on items. |
| `rackbeat_set_customer_group_price` *(write)* | Set a customer group's special sales price on one item. |
| `rackbeat_create_customer` *(write)* | Create a customer. |
| `rackbeat_update_customer` *(write)* | Change a customer: address, e-mails, terms, group, barred. |
| `rackbeat_add_customer_contact` *(write)* | Add a contact person to a customer. |
| `rackbeat_list_suppliers` | List or search suppliers. |
| `rackbeat_get_supplier` | One supplier with address, terms, group and expected delivery time. |
| `rackbeat_list_supplier_products` | The products one supplier delivers, with the supplier's prices, product numbers and minimum orders. |
| `rackbeat_set_supplier_price` *(write)* | Set a supplier's price, discount, minimum order and product number for one product. |
| `rackbeat_get_supplier_delivery_time` | Average delivery time of one supplier, from the goods received. |
| `rackbeat_create_supplier` *(write)* | Create a supplier. |
| `rackbeat_update_supplier` *(write)* | Change a supplier: address, e-mail, terms, group, delivery time, barred. |
| `rackbeat_add_note` *(write)* | Put an internal note on an order, a customer, a supplier, a purchase order, a customer invoice or a supplier invoice. |
| `rackbeat_list_offers` | List or search offers (quotes). |
| `rackbeat_get_offer` | One offer with lines and totals. |
| `rackbeat_create_offer` *(write)* | Create an offer (quote) for a customer. |
| `rackbeat_update_offer` *(write)* | Change an offer. |
| `rackbeat_send_offer` *(write)* | E-mail the offer to the customer's offer e-mail address, with the layout set up in Rackbeat. |
| `rackbeat_accept_offer` *(write)* | Mark an offer as accepted by the customer. |
| `rackbeat_reject_offer` *(write)* | Mark an offer as rejected. |
| `rackbeat_convert_offer_to_order` *(write)* | Turn an accepted offer into an order. |
| `rackbeat_delete_offer` *(delete/cancel)* | Delete an offer that is still a draft. |
| `rackbeat_list_orders` | List or search sales orders. |
| `rackbeat_get_order` | One sales order with lines, quantities shipped and invoiced, and totals. |
| `rackbeat_list_unshipped_order_lines` | Order lines not yet shipped, across all orders: what is ordered and what is shipped, line by line. |
| `rackbeat_create_order` *(write)* | Create a sales order for a customer. |
| `rackbeat_update_order` *(write)* | Change an order: dates, references, address, note. |
| `rackbeat_update_order_line` *(write)* | Change one line of an order that is not shipped, invoiced or cancelled. |
| `rackbeat_remove_order_line` *(delete/cancel)* | Remove one line from such an order. |
| `rackbeat_add_order_line` *(write)* | Add one line to an order. |
| `rackbeat_book_order` *(write)* | Book a draft order, so stock is reserved and it can be shipped. |
| `rackbeat_send_order` *(write)* | E-mail the order confirmation to the customer's order e-mail address. |
| `rackbeat_reopen_order` *(write)* | Reopen a booked order so it can be changed. |
| `rackbeat_cancel_order` *(delete/cancel)* | Cancel an order. |
| `rackbeat_create_shipment` *(write)* | Create a shipment (picking list) for what can be shipped on an order. |
| `rackbeat_ship_order` *(write)* | Create a shipment for an order and mark it shipped at once, so stock is drawn. |
| `rackbeat_create_back_order` *(write)* | Move what cannot be delivered now on an order to a new back order. |
| `rackbeat_create_invoice_from_order` *(write)* | Create a customer invoice for what is not yet invoiced on an order. |
| `rackbeat_delete_order` *(delete/cancel)* | Delete an order that is still a draft. |
| `rackbeat_list_shipments` | List shipments (picking lists): what is picked and shipped. |
| `rackbeat_get_shipment` | One shipment with its lines. |
| `rackbeat_mark_shipment_picked` *(write)* | Mark all lines of a shipment as picked. |
| `rackbeat_update_shipment_line` *(write)* | Change one line of a shipment before it is shipped: quantity (part delivery), location, batches, picked. |
| `rackbeat_mark_shipment_shipped` *(write)* | Mark a shipment as shipped, so stock is drawn. |
| `rackbeat_list_customer_invoices` | List or search customer invoices and credit notes. |
| `rackbeat_get_customer_invoice` | One customer invoice or credit note with lines, totals and balance. |
| `rackbeat_create_customer_invoice` *(write)* | Create a customer invoice without an order. |
| `rackbeat_update_customer_invoice` *(write)* | Change a draft invoice. |
| `rackbeat_update_customer_invoice_line` *(write)* | Change one line of a customer invoice that is not booked. |
| `rackbeat_remove_customer_invoice_line` *(delete/cancel)* | Remove one line from such an invoice. |
| `rackbeat_book_customer_invoice` *(write)* | Book a draft invoice: it gets its final number and goes on to the accounting system Rackbeat is connected to. |
| `rackbeat_send_customer_invoice` *(write)* | E-mail a booked invoice to the customer's invoice e-mail address. |
| `rackbeat_create_credit_note` *(write)* | Create a credit note for a booked invoice, as a draft to check and book. |
| `rackbeat_create_shipment_from_invoice` *(write)* | Create a shipment for an invoice without an order. |
| `rackbeat_delete_customer_invoice` *(delete/cancel)* | Delete an invoice that is still a draft. |
| `rackbeat_get_order_revenue` | Orders with totals, cost and profit for revenue figures, filtered by period, customer, customer group or item. |
| `rackbeat_list_purchase_orders` | List or search purchase orders. |
| `rackbeat_get_purchase_order` | One purchase order with lines, quantities received and totals. |
| `rackbeat_list_unreceived_lines` | The lines of one purchase order that have not been received yet. |
| `rackbeat_create_purchase_order` *(write)* | Create a purchase order to a supplier. |
| `rackbeat_update_purchase_order` *(write)* | Change a purchase order. |
| `rackbeat_update_purchase_order_line` *(write)* | Change one line of a purchase order that is not received, invoiced or cancelled. |
| `rackbeat_remove_purchase_order_line` *(delete/cancel)* | Remove one line from such a purchase order. |
| `rackbeat_book_purchase_order` *(write)* | Book a draft purchase order, so it counts as on its way. |
| `rackbeat_send_purchase_order` *(write)* | E-mail the purchase order to the supplier's e-mail address. |
| `rackbeat_approve_purchase_order` *(write)* | Approve a purchase order, where purchases are approved in Rackbeat before they are sent. |
| `rackbeat_reopen_purchase_order` *(write)* | Reopen a booked purchase order so it can be changed. |
| `rackbeat_cancel_purchase_order` *(delete/cancel)* | Cancel a purchase order; it stays in Rackbeat as cancelled. |
| `rackbeat_receive_purchase_order` *(write)* | Create a goods receipt for what has not been received on a purchase order. |
| `rackbeat_list_purchase_receipts` | List goods receipts: what has arrived and what is waiting to be received. |
| `rackbeat_get_purchase_receipt` | One goods receipt with its lines. |
| `rackbeat_update_receipt_line` *(write)* | Change one line of a goods receipt before it is received: quantity (part delivery), location, batches. |
| `rackbeat_mark_receipt_received` *(write)* | Mark a goods receipt as received, so the goods go into stock. |
| `rackbeat_delete_purchase_order` *(delete/cancel)* | Delete a purchase order that is still a draft. |
| `rackbeat_list_supplier_invoices` | List or search supplier invoices. |
| `rackbeat_get_supplier_invoice` | One supplier invoice with lines and totals. |
| `rackbeat_create_supplier_invoice` *(write)* | Register a supplier invoice in Rackbeat (cost prices of the goods). |
| `rackbeat_create_supplier_invoice_from_purchase_order` *(write)* | Turn a purchase order into a draft supplier invoice, with its lines and prices. |
| `rackbeat_update_supplier_invoice` *(write)* | Change a supplier invoice that is not booked. |
| `rackbeat_delete_supplier_invoice` *(delete/cancel)* | Delete a supplier invoice that is still a draft and has never been booked. |
| `rackbeat_create_supplier_credit_note` *(write)* | Create a credit note for a booked supplier invoice, as a draft to check and book. |
| `rackbeat_check_supplier_invoice` | Invoice control: a supplier invoice against its purchase order, item by item (quantity invoiced, ordered and received; net unit price), in a fixed form. |
| `rackbeat_book_supplier_invoice` *(write)* | Book a draft supplier invoice or credit note: it updates cost prices and goes on to the accounting system Rackbeat is connected to. |
| `rackbeat_list_production_orders` | List or search production orders. |
| `rackbeat_get_production_order` | One production order with what is produced, the components and what is registered. |
| `rackbeat_list_missing_components` | Components missing in stock for one production order. |
| `rackbeat_create_production_order` *(write)* | Create a production order for one or more bills of materials. |
| `rackbeat_start_production_order` *(write)* | Start a production order. |
| `rackbeat_register_production` *(write)* | Register what has been produced on a production order: the produced items go into stock and the components are drawn. |
| `rackbeat_reopen_production_order` *(write)* | Reopen a finished production order. |
| `rackbeat_cancel_production_order` *(delete/cancel)* | Cancel a production order; it stays in Rackbeat as cancelled. |
| `rackbeat_list_location_stock` | What is on one or more locations: the items and their stock. |
| `rackbeat_list_inventory_transactions` | Every stock movement (in and out, with unit price), newest first. |
| `rackbeat_list_stock_adjustments` | Stock adjustments (regulations) with reason, item, location and quantity. |
| `rackbeat_create_stock_adjustments` *(write, batch)* | Adjust stock on up to 200 items in one call: add or remove a quantity (damaged, found, used), or set the stock on a location to a counted quantity. |
| `rackbeat_book_stock_adjustment` *(write)* | Book a draft stock adjustment, so the stock changes. |
| `rackbeat_list_stock_moves` | Moves of stock between locations in the same warehouse. |
| `rackbeat_move_stock` *(write)* | Move stock from one location to another (shelf to shelf, warehouse to warehouse without transport). |
| `rackbeat_list_stock_counts` | Counted quantities waiting to be booked (stock count drafts). |
| `rackbeat_create_stock_count` *(write)* | Register counted quantities per item and location as a stock count draft; book it with book_stock_count to set the stock to the count. |
| `rackbeat_book_stock_count` *(write)* | Book one stock count draft: the stock is set to the counted quantity and the difference is adjusted. |
| `rackbeat_list_transport_movements` | Moves of stock between warehouses via transport, with expected arrival. |
| `rackbeat_create_transport_movement` *(write)* | Send stock from one warehouse to another via a transport location. |
| `rackbeat_book_transport_movement` *(write)* | Book a transport movement: the goods leave the from location. |
| `rackbeat_create_transport_receipt` *(write)* | Create the receipt for a booked transport movement at the destination; receive it with receive_transport_movement. |
| `rackbeat_receive_transport_movement` *(write)* | Receive a transport movement receipt at the destination: the goods go into stock there. |
| `rackbeat_get_report` | One of Rackbeat's reports: stock valuation (per item, or the total), reordering, sales, sales against budget, batches, and stock and batch counts. |
| `rackbeat_get_item_ledger` | The ledger of one item: every movement in and out with running stock and value, for a period. |

Answers keep Rackbeat's own field names. Lists give one page (`page`, `limit` up to 250, Rackbeat's default 20) with `total` and `pages`, and take `fields` to ask only for some fields. Records are named by their number, as shown in Rackbeat; a number may hold `/`, `+`, `?` or spaces (`ABC/123+DEF`), and goes into the address encoded twice, as Rackbeat asks. `rackbeat_check_connection`, `rackbeat_get_stock_status` and `rackbeat_get_reorder_list` answer in a fixed form (`outputSchema`). A document is created as a draft unless `draft` is false; `sendMail` e-mails a booked document with the layout set up in Rackbeat.

Not covered yet (see the repository's issues): changing settings (bank accounts, layouts, currencies, terms, employees, custom fields, webhooks), custom field values on records, changing the lines of a goods receipt or shipment before it is marked, collections and their lines, PDFs and attachments, budgets, and the plugin and webshop endpoints.

## Access to Rackbeat

The server uses an API key made by an administrator of the Rackbeat account under **Company settings > API** (Indstillinger > API). The key is sent as `Authorization: Bearer <key>` to `https://app.rackbeat.com/api`. A key can be limited to some areas (scopes) when it is made; the tools that need an area the key lacks answer with HTTP 403. Rackbeat allows 480 requests a minute per account; the server waits and retries a read that is throttled.

## Data

- **Nothing is stored.** The server keeps no answers, not even briefly in memory between calls.
- **Passed on only at the user's request.** Answers go only to the client of the person who called the tool.
- **The audit log** (when enabled) holds numbers, flags and counts, never names, e-mail addresses or free text (free text is hashed). For a change it also holds the new prices and stock limits (`sales_price`, `recommended_cost_price`, `min_stock` and the like, also per row of a batch), the largest discount in percent on the document, and `mailChanged: true` when an e-mail address or copy that documents go to was set, never the address itself.
- **No bank details.** A supplier's bank details are never shown: every answer has `has_bank_account` (true or false) in place of `bank_account`, and no tool sends them.
- **Stock changes are dated today or up to 31 days back.** Rackbeat takes any date, but a stock adjustment, move or count dated further back changes stock values in a period that is usually closed in the accounts (Rackbeat's API does not say which periods are closed); a later date is refused too.

## Quick start

Requires Node.js 22 or later and an API key for a Rackbeat account (see [Access to Rackbeat](#access-to-rackbeat)). The package is not on npm. From the next release on, each [GitHub release](https://github.com/borgels/mcp-server-rackbeat/releases) has the package tarball attached; install it with (replace `X.Y.Z` with the release's version):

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

From a source checkout, use `"command": "node"` with `"args": ["/path/to/mcp-server-rackbeat/dist/transports/stdio.js"]` instead.

### Docker and HTTP

Images are published to `ghcr.io/borgels/mcp-server-rackbeat`: `latest` and the commit SHA from `main`, and `vX.Y.Z` for release tags. The container serves streamable HTTP at `/mcp` on port 3000, plus an unauthenticated `GET /healthz`.

```bash
TOKEN=$(openssl rand -hex 32); echo "$TOKEN"
docker run -d --name rackbeat-mcp -p 127.0.0.1:3000:3000 \
  -e RACKBEAT_API_KEY=<key> \
  -e RACKBEAT_BASE_URL=<base url> \
  -e MCP_HTTP_TOKEN="$TOKEN" \
  ghcr.io/borgels/mcp-server-rackbeat:latest

claude mcp add --transport http rackbeat http://127.0.0.1:3000/mcp \
  --header "Authorization: Bearer $TOKEN"
```

To keep an audit log in the container, mount a writable directory and point `RACKBEAT_AUDIT_LOG` into it (e.g. `-v rackbeat-audit:/audit -e RACKBEAT_AUDIT_LOG=/audit/audit.jsonl`); the image runs as the `node` user and `/app` is not writable.

Clients send `Authorization: Bearer <MCP_HTTP_TOKEN>`. The server will not start on a non-loopback address without a token of at least 32 characters. It does not terminate TLS; run it behind a reverse proxy or gateway that does.

## Configuration

Configuration is read from the environment (see `.env.example`). Invalid numbers, booleans, URLs and unknown tool names stop the server at startup. Booleans accept `true`/`false`, `1`/`0`, `yes`/`no` and `on`/`off`.

### Upstream API

| Variable | Default | Description |
|---|---|---|
| `RACKBEAT_API_KEY` | – | **Required.** API key of the Rackbeat account. |
| `RACKBEAT_BASE_URL` | `https://app.rackbeat.com/api` | Base URL of the API. Must be `https` on `app.rackbeat.com` (loopback `http` is allowed for local mocks). |
| `RACKBEAT_ALLOW_CUSTOM_BASE_URL` | `false` | Allow a base URL on another host than `app.rackbeat.com`. |
| `RACKBEAT_TIMEOUT_MS` | `30000` | Timeout per request attempt. |
| `RACKBEAT_MAX_CONCURRENCY` | `4` | Maximum concurrent upstream requests. |
| `RACKBEAT_MAX_RESPONSE_BYTES` | `10485760` | Largest response body read (at most 100 MB). |

### Access control

| Variable | Default | Description |
|---|---|---|
| `RACKBEAT_ENABLE_WRITES` | `false` | Enable the write tools. |
| `RACKBEAT_DISABLED_TOOLS` | – | Comma-separated tool names to disable, with or without the `rackbeat_` prefix. |
| `RACKBEAT_AUDIT_LOG` | – | Path of a JSONL audit log: one record per tool call start, finish and error, with ids in clear text, free text hashed, duration, status and the caller passed by an embedding host. Write tools refuse to run if the log cannot be written. |

### HTTP transport

| Variable | Default | Description |
|---|---|---|
| `MCP_HTTP_TOKEN` | – | Bearer token, at least 32 printable ASCII characters (also on loopback). Required unless bound to loopback. |
| `MCP_HTTP_HOST` or `HOST` | `127.0.0.1` (`0.0.0.0` in the image) | Bind address; `MCP_HTTP_HOST` takes precedence. |
| `PORT` | `3000` | Listen port. |
| `MCP_ALLOWED_ORIGINS` | localhost origins | Comma-separated browser origins allowed to call the server. |
| `MCP_ALLOW_ANY_ORIGIN` | `false` | Allow any origin; requires a token. |
| `MCP_ALLOWED_HOSTS` | loopback names on a loopback bind | Comma-separated accepted `Host` header names. |
| `MCP_MAX_BODY_BYTES` | `10485760` | Maximum request body. |
| `MCP_AUTH_FAILURE_LIMIT`, `MCP_AUTH_FAILURE_WINDOW_MS` | `20`, `60000` | Failed-authentication limit per client address; `0` disables it. |
| `MCP_HTTP_ALLOW_UNAUTHENTICATED` | `false` | Permit a non-loopback bind without a token. Only for isolated networks. |

## Embedding (`./gateway`)

A host application can run the tools in-process instead of over MCP:

```ts
import { createRackbeatGateway, rackbeatToolCatalog } from 'mcp-server-rackbeat/gateway';

const gateway = createRackbeatGateway({ apiKey: tenant.apiKey });
const result = await gateway.callTool('get_stock_status', { number: '1001' }, { caller: 'user@example.test' });
```

- **Explicit credentials.** `apiKey` is required; a missing key throws when the gateway is created. `baseUrl` defaults to `https://app.rackbeat.com/api`, the one Rackbeat host. A gateway never reads `RACKBEAT_API_KEY` or `RACKBEAT_BASE_URL` from the environment, so one tenant cannot silently fall back to the process's credentials. The stdio and HTTP transports still read them from the environment.
- **Several tenants in one process.** Create one gateway per set of credentials. Each instance redacts error text, tool results and audit records with its own key only; no secret is kept in a process-wide registry, and a dropped instance releases its key.
- **Instance policy from the host.** Pass `policy` to `createRackbeatGateway`: `enableWrites` (default false), `disabledTools` (must name known tools) and `audit`, a function that receives each audit record instead of `RACKBEAT_AUDIT_LOG` (without it the instance writes no audit; a write tool does not run if the sink throws on its start record). An instance with `policy` reads none of `RACKBEAT_ENABLE_WRITES`, `RACKBEAT_DISABLED_TOOLS`, `RACKBEAT_AUDIT_LOG` or `RACKBEAT_ALLOW_CUSTOM_BASE_URL`, so tenants in one process can have different settings. Without `policy` the instance uses the environment, like the MCP server. Each call runs in a scope of its own, so a call made from inside another instance's call never inherits its policy, sink or redactor, and every audit record is redacted as a whole with the instance's own key before the sink sees it. The limits (`RACKBEAT_TIMEOUT_MS`, ...) are still read from the environment and apply to every gateway in the process. Per-user and per-tenant authorization is the host's job.
- **Result format.** A successful `callTool` result has `structuredContent` and one text block: a short summary, a blank line, and the same data as compact JSON, as the MCP specification recommends (many clients read only the text). The JSON is built from the redacted result, so it holds exactly `structuredContent`. An error result has only its text (a batch in which every row failed also keeps its outcome per row in `structuredContent`), and, when the upstream API answered with an HTTP error, `failure: { httpStatus, requestId? }`: the status, and the vendor's request id from a response header (`REQUEST_ID_HEADERS` in `src/errors.ts`) only when it is a hex id of 8 to 64 characters (one run of hex digits, or groups of four or more joined by single hyphens, as in a UUID) and does not hold the shape of a personal number. A host can count failures from it without reading their text. Never the response body, the vendor's error code or message.
- **Answers in a fixed form.** A tool that declares an output form (`outputSchema` in the catalog and on `gateway.tools`, JSON Schema with an object root) returns its data as `structuredContent` in exactly that form: amounts as decimal strings with exactly two decimals and an ISO 4217 currency code (or integers in minor units, named so, also for a currency with 0 or 3 decimals), dates as ISO 8601, a value the vendor did not give as `null`. A host can list the form to its clients and check each answer against it. Over MCP the server checks the answer itself before it sends `structuredContent`; one that does not fit is never refused, it goes on as text only behind a note that the call succeeded, marked as an error for the protocol only (a client with the form refuses a successful answer without `structuredContent`). A tool without a form passes the vendor's data on as before.
- **Act as a person.** A host that has verified the person a call is made for passes `actAs: { email, name? }` in the call context (`src/act-as.ts`). A handler reads it with `currentActAs()` and makes the call's changes as the person's own user in the system, found by that email (a header or a user field, as the vendor documents it). When the person has no single active user there, or the key may not act for others, the handler throws `ActAsRefusedError` and the result is an error with `actAsRefused` (`no_user`, `not_permitted`) and a fixed text: a change is never made as the key's own user instead. A malformed `actAs` refuses the call (`invalid`) before anything is sent. Whether a read also goes as the person is decided per server and written in its README. The server adds the email to no audit record, text or field of its own; data the system returns is passed on as it is. Only an absent `actAs` means no person (`null` is refused). Without `actAs` every call runs as the key's own user. **In this server `actAs` is ignored:** a Rackbeat API key belongs to the account, and the API has no way to act as one of its users, so every call is made with the account's key.
- **Changes in batch.** A batch tool changes many independent rows in one call (`src/batch.ts`): its input is `items`, 1 to 200 rows (`MAX_BATCH_ITEMS`; a tool may set a lower limit for its API, never a higher one). Every row is checked before anything is sent (its schema, then the tool's own check, such as two rows for the same record); one bad row and nothing is sent, and the error names the row (`items[3].price`). Where the API has a batch endpoint the rows go through it, split into the vendor's own chunk size; otherwise each row is its own request, at most 4 at a time (`BATCH_CONCURRENCY`). After a 401, 403 or 429 the rows not yet sent are not sent. The answer's `structuredContent` has `total`, `ok`, `failed`, `unknown` and `items`, one outcome per row by its `index`: `ok`, `failed` (certainly not carried out, with the reason: never sent, or its write request itself was refused with a 4xx other than 408) or `unknown` (a timeout, a 3xx, a 408 or a 5xx on the write, or any error from a request after the write: it may have been carried out, so check it before repeating it). A server marks the one request that writes a row with `rowWrite`; an error from any other request leaves the row `unknown`. The person to act as is resolved once, before the rows are sent. A result withheld by the key check says that the rows may have been carried out. The text says first what happened to the rows; it says that the call changed nothing only when every row failed, and only then is the result an error. The catalog marks a batch tool with `batch: { itemsField: 'items', maxItems, itemLogFields }`: `itemLogFields` names the fields of a row a host may log (ids, numbers, amounts; never free text), so a host can write one log line per row before it calls the tool and one outcome per row after it. For the host's permission check a batch is one call to one tool.
- **Tool catalog.** `rackbeatToolCatalog` is a frozen list of every tool: `name` (without the `rackbeat_` prefix), `title`, `description`, `riskLevel` (`read`, `write` or `destructive`), `enabledByDefault`, `inputSchema` (JSON Schema), `outputSchema` (JSON Schema, only on a tool with a fixed answer form), `batch` (only on a batch tool, see above), `functions` (the business functions it carries out, see below), `broad` (true when a tool can read more than its name says, so a host gives it only to roles that may read everything) and `upstream`, the API requests the tool may make (`access`, `method` and path template). It is generated from the same tool table as the MCP server, so it cannot drift from the registered tools. `rackbeatGatewayTools` holds the same definitions without `upstream` and `broad`; `gateway.tools` lists those enabled on the instance.
- **Business functions.** Every tool says which business functions it carries out against the vendor's API: `functions` on the tool definition, in the catalog and on `gateway.tools`, with ids from the shared, versioned list in `src/functions.ts` (`supplier.create`, `supplier.bank_details`, `payment.approve`, `payment.execute`, `payment.refund`, `payment.register`, `ledger.post`, `invoice.issue`, `credit_note.issue`, `payroll.change`, `user.create`, `user.assign_role`, `user.grant_admin`). A host uses them to warn about segregation of duties, for example that one person can both create a supplier and pay it. A read tool has `functions: []`. A write tool that carries out none of them also has `[]`, with a comment saying so. In Rackbeat, booking or sending a customer invoice names `invoice.issue`, a credit note `credit_note.issue`, a supplier invoice `ledger.post` and a new supplier `supplier.create`. A tool that does two names both: one that creates a supplier together with its bank details has `['supplier.create', 'supplier.bank_details']`, and one that sends an invoice and posts it has `['invoice.issue', 'ledger.post']`. An id never changes meaning: a changed function gets a new id and the old one is marked `deprecated`; the list only grows, and each change raises `FUNCTIONS_VERSION`. `rackbeatServerInfo` says which version of the list the tools are labelled against (`functionsVersion`) and, when it is known, the vendor's API version (`vendorApi`, null for the Rackbeat API), so a host can see when either changes. The conformance test runs `functionLabelProblems` on the catalog: a tool without `functions`, an unknown or deprecated id, or a function on a read tool fails it.

## Threat model

What this server guarantees about the API key, and what it does not. It is
the yardstick for every change that touches errors, results or audit.

**Scope.** Guarantees (a), (b) and (c) apply to the embeddable gateway
(`./gateway`), the surface a multi-tenant host uses. The standalone MCP
server, configured from the environment for one key, keeps best-effort
redaction: its errors and audit records are redacted with its key, but it is
not held to these guarantees.

**Guaranteed:**

- **(a) The key never reaches anything persisted or shared:** audit sinks and
  the audit log file, logs, error texts, export hooks or files. Errors are
  our own texts; audit records and everything a gateway instance returns are
  redacted with the instance's own key before they leave it.
- **(b) No vendor-controlled free text in errors.** An error carries our own
  fixed text, the HTTP status, numbers we parse (Retry-After), and codes from
  a fixed list we wrote down; never a response body, a vendor message or
  code, a redirect's `Location`, a type or field name from the vendor, or
  the message of an error thrown while reading a response. One exception,
  so the AI can correct its input: a 422 names the fields Rackbeat refused
  (only keys in the form of a field name, `lines.0.item_id`: letters, digits,
  underscores and dots, at most 10), each with a short reason of our own
  chosen from the kind of Rackbeat's message; the message itself is never
  shown, since it can quote the input. A failure kept
  inside an otherwise returned result is the status or a fixed text as well.
  Errors never quote the key, the configured address or a refused configuration value (a timeout names its limit in milliseconds).
- **(c) Results go only to the tenant whose key it is.** One gateway
  instance per tenant; every call runs in a scope of its own; nothing about a
  tenant is kept in process-wide state. The MCP server serves one key.

**Not guaranteed (residual risk):** a vendor that deliberately echoes the
customer's own key back in data. Results are redacted on a best-effort
basis: the exact key and its URL- and JSON-encoded forms, in strings, object
keys and the string form of numbers and booleans, are replaced by
`"‹redacted›"` before anything is serialised. Only the whole key is matched
in a result or an error text: the system's data is passed on as it came, and
a text that only shares some characters with the key is ordinary data. A key
that comes back otherwise transformed (cut short, split into pieces,
reversed, re-encoded, hashed) is not recognised. Such data reaches only the
tenant whose key it is, which already holds the key. **What leaves a gateway does not hold the key.** This is checked at
the sink, not inferred from our texts: every output is checked in its final
form, and one that fails the check is replaced by a fixed fallback. A tool
result as a whole (outer fields such as `isError` included) must not hold
the whole key in any of its forms; the tool list, audit records, stderr
lines and construction errors must not hold a piece of 6 characters of the
key (or of one of its encoded forms). Pieces are looked for only there,
never in what goes back to the caller (`SecretRedactor.forRecords`), and a
value derived from a secret and something public (base64 of `id:secret`,
say) is added with `addDerived`, so it is only ever matched whole. A result becomes a fixed
"withheld" error, an audit record or line becomes a fixed one, and a
construction error becomes the fixed refusal. Every error a gateway throws is a fresh error in final form: no `cause`, a `stack` of only `name: message` (no frames, paths or function names), and name, message and stack masked against the secret. The fallbacks are a small,
closed set (`src/fallbacks.ts`), and a key that shares a piece with any of
them, or with the tool list, is refused when the gateway is created.

**Key admission.** Every key is a secret the vendor issues. A gateway
accepts only printable ASCII (0x21-0x7E) of at least 16 characters, checked
before anything is built from the key. As a cheap first filter it also
refuses a key that shares a piece of 6 characters with a string literal in
`src/` (`src/fixed-corpus.generated.ts`, kept up to date by a test). The
refusal is a fixed text that never repeats the key. The standalone MCP server applies the same redaction to errors
and audit records on a best-effort basis; its successful results are passed
on as the API returned them.

## Security model

- **One shared identity.** Every caller acts with the rights of the configured API key. Give it the least rights that work and rotate it regularly.
- **Per-user authorization belongs in front of the server.** The server checks a single bearer token and does not know the end user. For multi-user use, run it behind an identity-aware gateway that decides which users may call which tools, holds the bearer token, and is the only network path to the server. Hosts can also embed the tools through the `./gateway` module export and pass the caller identity into the audit log.
- **Tool access is not data access.** A gateway controls who may call which tool; every permitted caller still sees everything the API key can see. To separate data, run several instances with different keys.
- **Writes are off by default.** Write tools are annotated as destructive so clients can ask for confirmation. Read-only tools get a client that refuses non-GET requests. When `RACKBEAT_AUDIT_LOG` is set, a write tool does not run unless its start record is written; without it there is no audit record.
- **No answers are kept.** What the API answers is passed on to the caller and never stored or cached, not even briefly in memory: every call asks the API again. Rate limits are handled by retrying within a budget, not by reusing an earlier answer. The conformance test (`test/conformance.test.ts`) flags a cache in `src/`.
- **Upstream content is untrusted input.** Data returned by the API may be written by anyone with access to it. Tool results label it as data; clients that combine this server with other tools should treat it accordingly.
- **The API key stays on the API origin.** Redirects are never followed, the base URL must use `https`, and error messages and audit records are redacted (by each instance, with that instance's key) and size-capped. See the threat model above for what is and is not guaranteed.
- **The HTTP transport fails closed.** It refuses to start on a non-loopback address or with any origin allowed unless a token is set, compares tokens in constant time, throttles failed authentication per client address, checks `Origin` and `Host` (DNS rebinding), and caps request bodies.

Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## Development

```bash
npm run dev          # stdio transport
npm run dev:http     # HTTP transport on 127.0.0.1:3000
npm run typecheck
npm test
npm run build
```

`test/conformance.test.ts` checks the baseline shared by all servers built from this template: license, Node versions, strict type checking, CI steps and pinned actions, Dependabot, README sections, changelog, no answer cache, and a title, risk level and input schema for every tool in the catalog. It is the same file in every server; change it in the template, never in a server.

Project layout:

| Path | Contents |
|---|---|
| `src/tools/rackbeat.ts` | Shared tool table (MCP and gateway), policy and audit wrapper. |
| `src/tools/` | The tools by area: items, partners, sales, purchasing, production, inventory, reports, and the builders in `factory.ts`. |
| `src/rackbeat/` | Upstream client, shared schemas, draft checks, fixed answer forms, batches, policy, audit, tool annotations. |
| `src/transports/` | stdio and HTTP entry points; HTTP auth, origin and host checks. |
| `src/gateway.ts` | Embeddable entry point (`./gateway` export). |
| `src/config-env.ts` | Validated environment readers. |

## Releasing

1. Bump the version in `package.json`, `server.json` (`version`) and `src/version.ts`; tests and CI check that they agree. Update `CHANGELOG.md`. Merge.
2. Tag the merged commit and push the tag: `git tag vX.Y.Z && git push origin vX.Y.Z`. Every version gets its tag, also one that is only used embedded, so each published or vendored package can be traced to its commit.
3. `release.yml` tests and packs the tarball and attaches it to a GitHub release for the tag; `publish.yml` pushes the `vX.Y.Z` image. Publishing to npm and the MCP Registry is off until the package is on npm; the header of `.github/workflows/release.yml` says how to turn it on.

## License

The code is source-available under the [Functional Source License, Version 1.1, ALv2 Future License](LICENSE) (FSL-1.1-ALv2).

In plain words:

- **Allowed:** reading the code, running it, changing it, using it inside your own organisation (also commercially), using it for non-commercial education and research, and contributing changes back.
- **Not allowed:** making it, or something built from it, available to others as a commercial product or service that competes with it, for example a hosted service with the same functionality.
- **Becomes Apache-2.0:** each version is also licensed under the Apache License 2.0 from two years after it is released.

The terms in [LICENSE](LICENSE) are what apply; this summary does not replace them.
