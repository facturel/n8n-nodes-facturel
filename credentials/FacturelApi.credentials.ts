import type {
	IAuthenticateGeneric,
	ICredentialTestRequest,
	ICredentialType,
	Icon,
	INodeProperties,
} from 'n8n-workflow';

export class FacturelApi implements ICredentialType {
	name = 'facturelApi';

	displayName = 'Facturel API';

	icon: Icon = { light: 'file:../icons/facturel.svg', dark: 'file:../icons/facturel.dark.svg' };

	documentationUrl = 'https://github.com/facturel/n8n-nodes-facturel#credentials';

	properties: INodeProperties[] = [
		{
			displayName: 'API Token',
			name: 'token',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			placeholder: 'fct_...',
			description:
				'In Facturel, go to Más &gt; API and create a token with the "Para Zapier o Make" preset. To create invoices, also tick the permission to issue ("emitir"). The token is shown only once.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.token.trim()}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://api.facturel.com.ar',
			url: '/v1/cuenta',
		},
	};
}
