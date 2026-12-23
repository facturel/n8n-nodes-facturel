import type { INodeProperties } from 'n8n-workflow';

export const customerOperations: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		displayOptions: { show: { resource: ['customer'] } },
		options: [
			{
				name: 'Get',
				value: 'get',
				action: 'Get a customer',
				description: 'Find one customer by ID, CUIT, DNI or exact name',
			},
			{
				name: 'Get Many',
				value: 'getAll',
				action: 'Get many customers',
				description: 'List customers',
			},
		],
		default: 'get',
	},
];

export const customerFields: INodeProperties[] = [
	{
		displayName: 'Look Up By',
		name: 'lookUpBy',
		type: 'options',
		displayOptions: { show: { resource: ['customer'], operation: ['get'] } },
		options: [
			{ name: 'CUIT or DNI', value: 'taxId' },
			{ name: 'Exact Name', value: 'name' },
			{ name: 'Facturel ID', value: 'id' },
		],
		default: 'taxId',
	},
	{
		displayName: 'Value',
		name: 'lookUpValue',
		type: 'string',
		required: true,
		displayOptions: { show: { resource: ['customer'], operation: ['get'] } },
		default: '',
		description:
			'What to look for. If more than one customer matches, the node stops instead of choosing one.',
	},
	{
		displayName: 'Search',
		name: 'search',
		type: 'string',
		displayOptions: { show: { resource: ['customer'], operation: ['getAll'] } },
		default: '',
		placeholder: 'e.g. Lopez',
		description: 'Part of the name, CUIT or DNI. Leave it empty to list all.',
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		displayOptions: { show: { resource: ['customer'], operation: ['getAll'] } },
		typeOptions: { minValue: 1, maxValue: 50 },
		default: 50,
		description: 'Max number of results to return',
	},
];
