# Changelog

## Unreleased

- A draft is deleted only when it has never been more than a draft: a reopened order, offer, customer invoice or
  purchase order that was booked, sent, approved or received before (`booked_at`, `booked_by`, `approved_by`,
  `received_at` and the like), or that a shipment, goods receipt or credit note was made from, is refused. When
  Rackbeat's answer does not settle it, nothing is deleted.
- When Rackbeat refuses input (HTTP 422), the error names the refused fields (`customer_id`, `lines.0.item_id`),
  each with a short reason of our own ("is required", "names a record that does not exist"), so the AI can correct
  the input. Rackbeat's own message is never shown.
- Item numbers with `/`, `+`, `?` or spaces work: numbers go into the address encoded twice, as Rackbeat asks
  (`ABC/123+DEF` is sent as `ABC%252F123%252BDEF`), and are no longer refused.
- Part deliveries: `update_receipt_line` and `update_shipment_line` change one line of a goods receipt or shipment
  before it is marked (quantity, location, batches, and picked for a shipment line). A receipt or shipment that is
  already marked is not changed.
- Stock adjustments, moves and count bookings are dated today or up to 31 days back; an earlier date is refused.
- The audit record of a change holds the new prices and stock limits (also per row of a batch), the largest
  discount in percent, and `mailChanged: true` when an e-mail address or copy that documents go to was set (never
  the address).
- Bank details are never shown: answers have `has_bank_account` in place of `bank_account` (suppliers, and any
  other answer that carries bank fields).
- Supplier invoices: `update_supplier_invoice` (not when booked), `delete_supplier_invoice` (only a draft that was
  never booked), `create_supplier_credit_note`, and `check_supplier_invoice`, invoice control against the purchase
  order item by item. `book_supplier_invoice` is also labelled `credit_note.issue`, since it books credit notes.
- Change or remove one line of an order, purchase order or customer invoice (`update_*_line`, `remove_*_line`),
  refused when the document is done (shipped, received, invoiced, booked, cancelled) or Rackbeat does not say.
- `set_supplier_price` and `set_customer_group_price`.
- `list_location_stock`: what is on one or more locations.
- The package is not on npm: README and server.json no longer offer `npx`; install from the tarball on the GitHub
  release. `release.yml` attaches the tarball to a release for the tag and skips npm and the MCP Registry until the
  repository variable `NPM_PUBLISH` is `true`.
- Planning answers in a fixed form: `get_reorder_suggestion` (what to buy per supplier, with quantities and lines for
  `create_purchase_order`), `get_incoming_goods` (what is on its way, across purchase orders) and
  `get_delivery_status` (which orders can be shipped from stock or goods on their way).
- `get_reorder_list` reads the whole reordering report before it filters, so an item to reorder on a later page of
  the report is no longer missed; page and limit now page the filtered items.

## 0.1.0

First version, built from Rackbeat's public API reference (developer.rackbeat.com).

- Reads: the connection and account, settings and lists (item groups, units, locations, variations, customer and
  supplier groups, payment and delivery terms, employees, currencies, layouts, languages, adjustment categories,
  custom fields, collections), products and bills of materials with stock figures, stock by location, inventory
  overview, the open orders, purchases and productions of an item, batches and serial numbers, product suppliers,
  customers with contacts and special prices, suppliers with their products and delivery time, offers, orders,
  unshipped order lines, shipments, customer invoices, purchase orders, unreceived lines, goods receipts, supplier
  invoices, production orders and missing components, inventory transactions, stock adjustments, moves, counts and
  transport movements, Rackbeat's reports (valuation, reordering, sales, sales budget, batches, counts), the item
  ledger and order revenue.
- Fixed answer forms for the connection, the stock status of an item and the reorder list.
- Changes in everyday work (off unless writes are enabled): create and change products, bills of materials,
  batches, customers, contacts and suppliers (never a supplier's bank details or payment type); notes; offers,
  orders, customer invoices, purchase orders and supplier invoices as drafts or booked; book, send, reopen, cancel,
  accept, reject and convert; shipments, back orders and invoices from orders; credit notes; goods receipts;
  production orders and registrations; stock adjustments (in batch), stock counts, moves and transport movements;
  sales prices and minimum stock in batch.
- Deletion only of drafts (orders, offers, customer invoices, purchase orders), checked on the record right before
  the delete. Products are barred, never deleted. Settings are read only; no tool names a receiver of money or mail.
  Dates that default to today are today in Denmark (Europe/Copenhagen).
