# n8n-nodes-facturel

n8n nodes for **Argentine electronic invoicing with ARCA (formerly AFIP)**. Turn Mercado Pago payments, spreadsheet rows or orders from any app into invoices with their CAE, using [Facturel](https://facturel.com.ar).

- **No certificates and no tax math in n8n.** You connect ARCA once in Facturel. Facturel picks the invoice type (A, B or C) and works out the VAT.
- **Protected against duplicates.** Every invoice carries a sale key, such as the order or payment number. If n8n runs again with the same key, you get the first invoice back.
- **Safe to try.** Test Mode is on by default and shows the invoice that would come out without issuing it.
- **The customer gets the invoice.** Facturel can email it with the official PDF, and you also get a link and the file.

[Installation](#installation) · [Credentials](#credentials) · [Operations](#operations) · [Example workflows](#example-workflows) · [Avoiding duplicates](#avoiding-duplicates) · [Compatibility](#compatibility) · [Resources](#resources)

## Installation

This node is verified by n8n and works on n8n Cloud and self-hosted n8n. In the editor, open the nodes panel, search for **Facturel**, pick it under **More from the community** and select **Install**. Only the instance owner or an admin can install nodes.

See the [n8n installation guide](https://docs.n8n.io/integrations/community-nodes/installation/) for other ways.

## Credentials

You need a [Facturel](https://facturel.com.ar) account with ARCA connected.

1. In Facturel, open **Más > API** and create a token.
2. Choose the preset **Para Zapier o Make**. It also works for n8n: it lets the token read invoices and customers and receive events.
3. If your workflow creates invoices, also tick the permission to issue.
4. Copy the token, which is shown only once, and paste it in the **Facturel API** credential in n8n.

To list products, the token also needs permission to read products (artículos).

## Operations

### Facturel

| Resource | Operation | What it does |
| --- | --- | --- |
| Invoice | Create | Issues an invoice, or simulates it in Test Mode. The customer can be a CUIT, a DNI, an email, an existing customer or a final consumer |
| Invoice | Download PDF | Gets the official PDF as a file |
| Invoice | Get | Gets one invoice with its lines, CAE and links |
| Invoice | Get Many | Lists invoices, credit notes and debit notes |
| Customer | Get | Finds one customer by CUIT, DNI, exact name or ID. If several match, it stops instead of guessing |
| Customer | Get Many | Lists up to 50 customers |
| Product | Get Many | Lists the products and services of the catalog |

### Facturel Trigger

Starts a workflow when an invoice is **issued**, **cancelled** or **rejected by ARCA**, wherever it was created. An invoice still waiting for ARCA sends no event until it is resolved. The webhook is registered and removed for you, and its signature is checked. Your n8n must have a public https address.

Facturel accepts 10 new webhooks per day per token, and each activation or test uses one. Events can take up to 3 minutes to arrive. If events stop arriving, turn the workflow off and on again: restarting n8n does not register the webhook again.

## Example workflows

Download a file and import it in n8n with **Import from file**. They come with Test Mode on.

| Workflow | What it does |
| --- | --- |
| [Mercado Pago payment to ARCA invoice](examples/mercado-pago-to-invoice.json) | Approved payments (link, checkout or QR) become invoices, from the date you choose. Transfers, subscriptions, Point sales, your own purchases and payments with a refund are skipped |
| [Google Sheets rows to ARCA invoices](examples/google-sheets-to-invoices.json) | Invoices the pending rows and writes back the number, the CAE and the PDF link |
| [New invoices to Google Sheets, with an alert on rejection](examples/invoice-events-to-sheets-and-email.json) | Keeps a log of every invoice and emails you when Facturel records a rejection by ARCA |

If Facturel, Mercado Libre or your online store already invoices your sales, do not also use a workflow for the same sales: they would be invoiced twice.

## Going live

1. With **Test Mode** on, run the workflow and check the type, the total and the customer.
2. Turn **Test Mode** off and activate the workflow.

With Test Mode off, invoices are issued when the active workflow runs by itself. In other cases:

- Running it by hand from the editor simulates.
- Running it with the n8n command line issues, and so does an active workflow that you opened to MCP clients.
- In a **sub-workflow** or with the **Retry** button the node stops without issuing, because n8n does not tell whether it comes from a test.
- When an **AI agent** uses the node as a tool, it stops without issuing.

To issue in any of those cases, add the option **Also Issue On**.

An invoice is a tax document: once ARCA authorizes it, it can only be cancelled with a credit note. For the same reason, let an AI agent issue only if you accept invoices that no person checked.

### What Create returns

| `status` | `issued` | Meaning |
| --- | --- | --- |
| `simulated` | `false` | Nothing was issued |
| `issued` | `true` | ARCA gave the CAE |
| `internal` | `true` | Internal document of an account without ARCA. It is not a tax invoice (`taxInvoice` is `false`) |
| `pending_arca` | `false` | Registered, waiting for ARCA. Do not create it again |
| `needs_action` | `false` | You have to finish it in Facturel |

If ARCA rejects the invoice or has not authorized it yet, the node stops, so that the next steps do not send it to your customer. With many items, set **On Error** to **Continue (using error output)** so that one sale does not stop the rest.

## Avoiding duplicates

**Sale Key** is required. Map it to something that belongs to the sale and never changes, such as `order-1043` or `mp-1234567890`.

- Same key and same data: you get the invoice that was already issued, with `repeated: true`.
- Same key and different data: the node stops and nothing is issued.
- This works within the same token. If you replace the token, check in Facturel before you run old sales again.
- Do not use `{{ $now }}`, a random value or the execution ID: each run would issue a new invoice.
- Do not use data from the Facturel Trigger to create invoices in the same account. That is a loop, and Facturel pauses the token.

## Limits

30 invoices per minute per token and 500 per day per account, up to 15 lines per invoice. The node waits and tries again when it reaches the limit per minute. Your Facturel plan may have its own monthly limit. Export invoices and credit notes are not created from this node.

## Compatibility

Tested with n8n 3.7.5 and 2.50.18. It has no runtime dependencies.

## Resources

- [Facturel](https://facturel.com.ar)
- [Facturel API for developers](https://facturel.com.ar/desarrolladores.html) (in Spanish)
- [Invoicing Mercado Pago payments automatically](https://facturel.com.ar/facturacion-automatica-mercado-pago.html) (in Spanish)
- [OpenAPI specification](https://api.facturel.com.ar/openapi.json)
- [n8n community nodes documentation](https://docs.n8n.io/integrations/#community-nodes)

## License

[MIT](LICENSE.md)
