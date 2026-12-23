import type { INodeProperties } from 'n8n-workflow';

const show = (operation: string[], extra: Record<string, string[]> = {}) => ({
	show: { resource: ['invoice'], operation, ...extra },
});

export const invoiceOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: ['invoice'] } },
		options: [
			{
				name: 'Create',
				value: 'create',
				action: 'Create an invoice',
				description: 'Issue an electronic invoice with its CAE, or simulate it with Test Mode',
			},
			{
				name: 'Download PDF',
				value: 'download',
				action: 'Download the PDF of an invoice',
				description: 'Get the official PDF as a file',
			},
			{
				name: 'Get',
				value: 'get',
				action: 'Get an invoice',
				description: 'Get one invoice with its lines, CAE and links',
			},
			{
				name: 'Get Many',
				value: 'getAll',
				action: 'Get many invoices',
				description: 'List invoices, credit notes and debit notes',
			},
		],
		default: 'create',
	},
];

export const invoiceFields: INodeProperties[] = [
	/* ---------------------------------- create ---------------------------------- */
	{
		displayName: 'Test Mode',
		name: 'testMode',
		type: 'boolean',
		displayOptions: show(['create']),
		default: true,
		description:
			'Whether to only simulate. When on, you see the invoice that would come out (type, VAT, total and customer) and nothing is issued. Turn it off when the workflow is ready.',
	},
	{
		displayName:
			'Test Mode is off: the active workflow issues real invoices before ARCA. Running it by hand from the editor still simulates, and sub-workflows, retries and AI agents stop. To change this, add the option "Also Issue On".',
		name: 'liveNotice',
		type: 'notice',
		displayOptions: {
			show: { resource: ['invoice'], operation: ['create'], testMode: [false] },
		},
		default: '',
	},
	{
		displayName: 'Sale Key',
		name: 'saleKey',
		type: 'string',
		required: true,
		displayOptions: show(['create']),
		default: '',
		placeholder: 'e.g. order-1043',
		description:
			'The order or payment number, different for each sale. With the same key Facturel never issues a second invoice: it returns the first one. Do not use data from the Facturel Trigger here.',
	},
	{
		displayName: 'Customer',
		name: 'customerType',
		type: 'options',
		displayOptions: show(['create']),
		options: [
			{
				name: 'By CUIT',
				value: 'cuit',
				description: 'If it is new, Facturel creates it with the data ARCA has',
			},
			{ name: 'By DNI', value: 'dni', description: 'Final consumer with name and DNI' },
			{ name: 'By Email', value: 'email', description: 'Final consumer with name and email' },
			{ name: 'By Facturel ID', value: 'customerId' },
			{
				name: 'Final Consumer',
				value: 'finalConsumer',
				description: 'Consumidor final, without identifying the customer',
			},
		],
		default: 'finalConsumer',
		description: 'Who the invoice is for',
	},
	{
		displayName: 'CUIT',
		name: 'cuit',
		type: 'string',
		displayOptions: show(['create'], { customerType: ['cuit'] }),
		default: '',
		placeholder: 'e.g. 30-12345678-9',
		description: 'Tax ID with 11 digits, with or without dashes',
	},
	{
		displayName: 'Legal Name',
		name: 'legalName',
		type: 'string',
		displayOptions: show(['create'], { customerType: ['cuit'] }),
		default: '',
		description: 'Only needed when ARCA has no data for that CUIT',
	},
	{
		displayName: 'DNI',
		name: 'dni',
		type: 'string',
		displayOptions: show(['create'], { customerType: ['dni'] }),
		default: '',
		placeholder: 'e.g. 30123456',
		description: 'National ID with 7 or 8 digits',
	},
	{
		displayName: 'Email',
		name: 'email',
		type: 'string',
		displayOptions: show(['create'], { customerType: ['email'] }),
		default: '',
		placeholder: 'e.g. nathan@example.com',
		description: 'Facturel finds the customer by this email, or creates it',
	},
	{
		displayName: 'Customer Name',
		name: 'customerName',
		type: 'string',
		displayOptions: show(['create'], { customerType: ['dni', 'email'] }),
		default: '',
	},
	{
		displayName: 'Customer Email',
		name: 'customerEmail',
		type: 'string',
		displayOptions: show(['create'], { customerType: ['cuit', 'dni'] }),
		default: '',
		placeholder: 'e.g. nathan@example.com',
		description: 'Saved only when the customer is new. The invoice goes to the email saved for that customer.',
	},
	{
		displayName: 'Customer ID',
		name: 'customerId',
		type: 'string',
		displayOptions: show(['create'], { customerType: ['customerId'] }),
		default: '',
		description: 'The "customerId" of a previous invoice, or the ID given by Customer &gt; Get',
	},
	{
		displayName: 'Define Lines',
		name: 'linesMode',
		type: 'options',
		displayOptions: show(['create']),
		options: [
			{ name: 'Using Fields Below', value: 'fields' },
			{ name: 'Using JSON', value: 'json' },
		],
		default: 'fields',
	},
	{
		displayName: 'Lines',
		name: 'lines',
		type: 'fixedCollection',
		typeOptions: { multipleValues: true, multipleValueButtonText: 'Add Line' },
		placeholder: 'Add Line',
		displayOptions: show(['create'], { linesMode: ['fields'] }),
		default: { line: [{ description: '', quantity: 1, unitPrice: 0 }] },
		description: 'What is being invoiced, up to 15 lines',
		options: [
			{
				displayName: 'Line',
				name: 'line',
				values: [
					{
						displayName: 'Description',
						name: 'description',
						type: 'string',
						default: '',
					},
					{
						displayName: 'Discount (%)',
						name: 'discount',
						type: 'number',
						default: 0,
					},
					{
						displayName: 'Quantity',
						name: 'quantity',
						type: 'number',
						default: 1,
					},
					{
						displayName: 'Unit Price',
						name: 'unitPrice',
						type: 'number',
						default: 0,
						description: 'In Argentine pesos, without a thousands separator',
					},
					{
						displayName: 'VAT Rate',
						name: 'vatRate',
						type: 'options',
						options: [
							{ name: '0%', value: '0' },
							{ name: '10.5%', value: '10.5' },
							{ name: '2.5%', value: '2.5' },
							{ name: '21%', value: '21' },
							{ name: '27%', value: '27' },
							{ name: '5%', value: '5' },
							{ name: 'Default', value: 'default' },
							{ name: 'Not Taxed (No Gravado)', value: 'NG' },
						],
						default: 'default',
						description:
							'Only for VAT-registered issuers (responsable inscripto). The default is 21%. Monotributo issuers can ignore it.',
					},
				],
			},
		],
	},
	{
		displayName: 'Lines (JSON)',
		name: 'linesJson',
		type: 'json',
		displayOptions: show(['create'], { linesMode: ['json'] }),
		default: '[\n  { "description": "Service", "quantity": 1, "unitPrice": 1000 }\n]',
		description:
			'List of up to 15 objects with description, quantity and unitPrice, and optionally vatRate and discount',
	},
	{
		displayName: 'Prices Include VAT',
		name: 'pricesIncludeVat',
		type: 'boolean',
		displayOptions: show(['create']),
		default: true,
		description:
			'Whether unit prices already include VAT, as in most online stores. Turn it off if your prices are net. It makes no difference for monotributo issuers.',
	},
	{
		displayName: 'Options',
		name: 'options',
		type: 'collection',
		placeholder: 'Add Option',
		displayOptions: show(['create']),
		default: {},
		options: [
			{
				displayName: 'Already Paid With',
				name: 'alreadyPaidWith',
				type: 'options',
				options: [
					{ name: 'Bank Transfer', value: 'transferencia' },
					{ name: 'Cash', value: 'efectivo' },
					{ name: 'Credit Card', value: 'credito' },
					{ name: 'Debit Card', value: 'debito' },
					{ name: 'Mercado Libre', value: 'mercadolibre' },
					{ name: 'Mercado Pago', value: 'mercadopago' },
					{ name: 'Tiendanube', value: 'tiendanube' },
				],
				default: 'mercadopago',
				description:
					'Marks the invoice as paid, so that the email goes out without a payment button. No money moves. That payment method must exist in your Facturel account.',
			},
			{
				displayName: 'Also Issue On',
				name: 'alsoIssueOn',
				type: 'multiOptions',
				default: [],
				description:
					'With Test Mode off, real invoices are issued when the active workflow runs by itself. Choose where else to issue them.',
				options: [
					{
						name: 'AI Agent Tools',
						value: 'agent',
						description: 'When an AI agent uses this node, which then chooses the sale key and the amounts',
					},
					{
						name: 'Manual Runs',
						value: 'manual',
						description: 'When you run the workflow from the editor',
					},
					{
						name: 'Retries',
						value: 'retry',
						description: 'When you use Retry in the list of executions',
					},
					{
						name: 'Sub-Workflows',
						value: 'integrated',
						description:
							'When another workflow calls this one, even if you run that one by hand',
					},
				],
			},
			{
				displayName: 'Due in Days',
				name: 'dueDays',
				type: 'number',
				typeOptions: { minValue: 0 },
				default: 0,
				description: 'Days the customer has to pay',
			},
			{
				displayName: 'Notes',
				name: 'notes',
				type: 'string',
				default: '',
				description: 'Text printed on the invoice',
			},
			{
				displayName: 'Purchase Order',
				name: 'purchaseOrder',
				type: 'string',
				default: '',
			},
			{
				displayName: 'Send Email to Customer',
				name: 'sendEmail',
				type: 'boolean',
				default: true,
				description:
					'Whether Facturel emails the invoice with its PDF to the customer, when the customer has an email. It is on unless you turn it off here.',
			},
			{
				displayName: 'Service Period End',
				name: 'servicePeriodEnd',
				type: 'dateTime',
				default: '',
			},
			{
				displayName: 'Service Period Start',
				name: 'servicePeriodStart',
				type: 'dateTime',
				default: '',
			},
		],
	},

	/* ----------------------------- get and download ----------------------------- */
	{
		displayName: 'Invoice ID',
		name: 'invoiceId',
		type: 'string',
		required: true,
		displayOptions: show(['get', 'download']),
		default: '',
		placeholder: 'e.g. cmp_85242',
		description: 'The ID given by this node or by the Facturel Trigger, not the printed number',
	},
	{
		displayName: 'Put Output File in Field',
		name: 'binaryPropertyName',
		type: 'string',
		required: true,
		displayOptions: show(['download']),
		default: 'data',
		hint: 'The name of the output binary field to put the file in',
	},

	/* --------------------------------- get many --------------------------------- */
	{
		displayName: 'Return All',
		name: 'returnAll',
		type: 'boolean',
		displayOptions: show(['getAll']),
		default: false,
		description: 'Whether to return all results or only up to a given limit',
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		displayOptions: {
			show: { resource: ['invoice'], operation: ['getAll'], returnAll: [false] },
		},
		typeOptions: { minValue: 1 },
		default: 50,
		description: 'Max number of results to return',
	},
	{
		displayName: 'Filters',
		name: 'filters',
		type: 'collection',
		placeholder: 'Add Filter',
		displayOptions: show(['getAll']),
		default: {},
		options: [
			{
				displayName: 'Customer ID',
				name: 'customerId',
				type: 'number',
				default: 0,
			},
			{
				displayName: 'From Date',
				name: 'dateFrom',
				type: 'dateTime',
				default: '',
			},
			{
				displayName: 'Search',
				name: 'search',
				type: 'string',
				default: '',
				description: 'Number, customer name or CUIT',
			},
			{
				displayName: 'To Date',
				name: 'dateTo',
				type: 'dateTime',
				default: '',
			},
		],
	},
];
