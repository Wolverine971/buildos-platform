// apps/web/src/routes/api/stripe/invoice/[id]/download/+server.ts
import { ApiResponse } from '$lib/utils/api-response';
import type { RequestHandler } from './$types';
import { StripeService } from '$lib/services/stripe-service';

export const GET: RequestHandler = async ({ params, locals: { safeGetSession, supabase } }) => {
	const { user } = await safeGetSession();
	if (!user) {
		return ApiResponse.unauthorized('Unauthorized');
	}

	if (!StripeService.isEnabled()) {
		return ApiResponse.badRequest('Stripe is not enabled');
	}

	const invoiceId = params.id;

	try {
		// Verify the invoice belongs to the user
		const { data: invoice, error } = await supabase
			.from('invoices')
			.select('stripe_invoice_id, invoice_pdf')
			.eq('stripe_invoice_id', invoiceId)
			.eq('user_id', user.id)
			.single();

		if (error || !invoice) {
			return ApiResponse.notFound('Invoice');
		}

		// If we already have the PDF URL, return it
		if (invoice.invoice_pdf) {
			return ApiResponse.success({ url: invoice.invoice_pdf });
		}

		// Downloading a PDF must never finalize a draft or otherwise change the invoice.
		const { invoice_pdf } = await StripeService.getClient().invoices.retrieve(invoiceId);
		if (!invoice_pdf) {
			return ApiResponse.badRequest('The PDF is not available for this invoice yet.');
		}
		return ApiResponse.success({ url: invoice_pdf });
	} catch (error) {
		console.error('Error retrieving invoice:', error);
		return ApiResponse.internalError(error, 'Failed to retrieve invoice');
	}
};
