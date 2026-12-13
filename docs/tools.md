# Tools

Every tool the server offers. The write tools run only with `RACKBEAT_ENABLE_WRITES=true` (or `policy.enableWrites` in the gateway); see [configuration.md](configuration.md#access-control).

- Read-only by default; writes are opt-in per instance. Which writes a person may make is the embedding host's decision; the server covers the API that people in the warehouse, purchasing, sales and the office use every day.
- Deletion is only of drafts that have never been more than that, checked on the record right before the delete: an order, offer, customer invoice, purchase order or supplier invoice that is not booked, sent, approved, shipped, received or invoiced, with no field saying it once was (such as `booked_at` or `approved_by` on a reopened document) and nothing made from it (a shipment, a goods receipt, a credit note). When Rackbeat's answer does not settle it, the record is not deleted. A booked document is cancelled or credited instead. Settings (bank accounts, layouts, currencies, payment and delivery terms, employees, custom fields, webhooks, users) are read only or not touched. Rackbeat moves no money; no tool takes a receiver of money or mail, and the supplier of an existing purchase order or supplier invoice is never changed (documents are e-mailed to the address on the customer or supplier; `update_customer` and `add_customer_contact` can change those addresses and copies as everyday customer work, which a host may restrict by role), and a supplier's bank details and payment type are never sent.
- One Rackbeat account per instance, through the account's API key.
- Two transports: stdio for local clients, stateless streamable HTTP for containers and gateways.
- Embeddable: the `./gateway` export exposes the same tools, validation, policy and audit to a host application.

## All tools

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
| `rackbeat_set_prices_and_stock_limits` *(write, batch)* | Set sales price, recommended cost price, minimum stock or minimum order on up to 200 products in one call, one request per product. Was `set_product_prices` before 0.2.0. |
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
| `rackbeat_update_offer` *(write)* | Change an offer. `lines` replaces all lines, and is refused when the offer is sent, accepted or rejected, or Rackbeat does not say. |
| `rackbeat_send_offer` *(write)* | E-mail the offer to the customer's offer e-mail address, with the layout set up in Rackbeat. |
| `rackbeat_accept_offer` *(write)* | Mark an offer as accepted by the customer. |
| `rackbeat_reject_offer` *(write)* | Mark an offer as rejected. |
| `rackbeat_convert_offer_to_order` *(write)* | Turn an accepted offer into an order. |
| `rackbeat_delete_offer` *(delete/cancel)* | Delete an offer that is still a draft. |
| `rackbeat_list_orders` | List or search sales orders. |
| `rackbeat_get_order` | One sales order with lines, quantities shipped and invoiced, and totals. |
| `rackbeat_list_unshipped_order_lines` | Order lines not yet shipped, across all orders: what is ordered and what is shipped, line by line. |
| `rackbeat_create_order` *(write)* | Create a sales order for a customer. |
| `rackbeat_update_order` *(write)* | Change an order: dates, references, address, note. `lines` replaces all lines, and is refused when the order is shipped, invoiced, cancelled or archived, or Rackbeat does not say; for one line use the line tools below. |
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
| `rackbeat_update_customer_invoice` *(write)* | Change a draft invoice. `lines` replaces all lines, and is refused when the invoice is booked, or Rackbeat does not say; for one line use the line tools below. |
| `rackbeat_update_customer_invoice_line` *(write)* | Change one line of a customer invoice that is not booked. |
| `rackbeat_remove_customer_invoice_line` *(delete/cancel)* | Remove one line from such an invoice. |
| `rackbeat_book_customer_invoice` *(write)* | Book a draft invoice: it gets its final number and goes on to the accounting system Rackbeat is connected to. |
| `rackbeat_send_customer_invoice` *(write)* | E-mail a booked invoice to the customer's invoice e-mail address. |
| `rackbeat_create_credit_note` *(write)* | Create a credit note for a booked invoice, as a draft to check and book. |
| `rackbeat_create_shipment_from_invoice` *(write)* | Create a shipment for an invoice without an order. |
| `rackbeat_delete_customer_invoice` *(delete/cancel)* | Delete an invoice that is still a draft. |
| `rackbeat_get_order_revenue` | Orders with totals, cost and profit for revenue figures, filtered by period (order date), customer, customer group or item. Each order in its own currency; the sums for all matching orders in the base currency. Paged. |
| `rackbeat_list_purchase_orders` | List or search purchase orders. |
| `rackbeat_get_purchase_order` | One purchase order with lines, quantities received and totals. |
| `rackbeat_list_unreceived_lines` | The lines of one purchase order that have not been received yet. |
| `rackbeat_create_purchase_order` *(write)* | Create a purchase order to a supplier. |
| `rackbeat_update_purchase_order` *(write)* | Change a purchase order; never its supplier. `lines` replaces all lines, and is refused when the purchase order is received, invoiced or cancelled, or Rackbeat does not say; for one line use the line tools below. |
| `rackbeat_update_purchase_order_line` *(write)* | Change one line of a purchase order that is not received, invoiced or cancelled. |
| `rackbeat_remove_purchase_order_line` *(delete/cancel)* | Remove one line from such a purchase order. |
| `rackbeat_book_purchase_order` *(write)* | Book a draft purchase order, so it counts as on its way. |
| `rackbeat_send_purchase_order` *(write)* | E-mail the purchase order to the supplier's e-mail address. |
| `rackbeat_approve_purchase_order` *(write)* | Approve a purchase order, where purchases are approved in Rackbeat before they are sent. |
| `rackbeat_reopen_purchase_order` *(write)* | Reopen a booked purchase order so it can be changed. |
| `rackbeat_cancel_purchase_order` *(delete/cancel)* | Cancel a purchase order; it stays in Rackbeat as cancelled. |
| `rackbeat_create_goods_receipt` *(write)* | Create a goods receipt for what has not been received on a purchase order; stock changes when it is marked received. `receive: true` also marks it received in the same call. Was `receive_purchase_order` before 0.2.0. |
| `rackbeat_list_purchase_receipts` | List goods receipts: what has arrived and what is waiting to be received. |
| `rackbeat_get_purchase_receipt` | One goods receipt with its lines. |
| `rackbeat_update_receipt_line` *(write)* | Change one line of a goods receipt before it is received: quantity (part delivery), location, batches. |
| `rackbeat_mark_receipt_received` *(write)* | Mark a goods receipt as received, so the goods go into stock. |
| `rackbeat_delete_purchase_order` *(delete/cancel)* | Delete a purchase order that is still a draft. |
| `rackbeat_list_supplier_invoices` | List or search supplier invoices. |
| `rackbeat_get_supplier_invoice` | One supplier invoice with lines and totals. |
| `rackbeat_create_supplier_invoice` *(write)* | Register a supplier invoice in Rackbeat (cost prices of the goods). |
| `rackbeat_create_supplier_invoice_from_purchase_order` *(write)* | Turn a purchase order into a draft supplier invoice, with its lines and prices. |
| `rackbeat_update_supplier_invoice` *(write)* | Change a supplier invoice that is not booked; never its supplier (delete the draft and make a new one). |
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
| `rackbeat_list_stock_at_locations` | What is on one or more locations: the items and their stock. Was `list_location_stock` before 0.2.0. |
| `rackbeat_list_inventory_transactions` | Stock movements (in and out, with unit price), newest first; by item or item group range, adjustment category, and booked or ledger date. |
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
| `rackbeat_get_report` | One of Rackbeat's reports: stock valuation (per item, or the total), sales against budget, batches, and stock and batch counts. The reordering report is read by `rackbeat_get_reorder_list` and `rackbeat_get_reorder_suggestion`; for sales figures use `rackbeat_get_order_revenue`. |
| `rackbeat_get_item_ledger` | The ledger of one item: every movement in and out with running stock and value, for a period. |

Answers keep Rackbeat's own field names. Lists give one page (`page`, `limit` up to 250, Rackbeat's default 20) with `total` and `pages`, and take `fields` to ask only for some fields. Records are named by their number, as shown in Rackbeat; a number may hold `/`, `+`, `?` or spaces (`ABC/123+DEF`), and goes into the address encoded twice, as Rackbeat asks. `rackbeat_check_connection`, `rackbeat_get_stock_status` and `rackbeat_get_reorder_list` answer in a fixed form (`outputSchema`). A document is created as a draft unless `draft` is false; `sendMail` e-mails a booked document with the layout set up in Rackbeat.

Not covered yet (see the repository's issues): changing settings (bank accounts, layouts, currencies, terms, employees, custom fields, webhooks), custom field values on records, collections and their lines, PDFs and attachments, budgets, and the plugin and webshop endpoints.
