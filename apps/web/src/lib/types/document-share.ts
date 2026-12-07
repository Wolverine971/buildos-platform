// apps/web/src/lib/types/document-share.ts
//
// Sharing one document (supabase/migrations/20261207180000_document_shares.sql): what the
// Share window, the reader page at /d/<token>, and the "Shared with me" list pass around.

export type DocumentShareLinkAccess = 'off' | 'view';

/** One invited person, as the document's project owner sees them. */
export type DocumentSharePerson = {
	id: string;
	email: string;
	access: 'view';
	invited_at: string;
	/** The last time they opened the document signed in; null until they have. */
	last_opened_at: string | null;
};

/** What the Share window shows for one document. */
export type DocumentShareState = {
	/** Only the project owner changes sharing; everyone else in the project reads this. */
	can_manage: boolean;
	link_access: DocumentShareLinkAccess;
	/**
	 * The document's share link. The owner gets it as soon as anything is shared; other
	 * project members only while "Anyone with the link" is on.
	 */
	url: string | null;
	/** Invited people. Emails are the owner's to see, so this is empty for everyone else. */
	people: DocumentSharePerson[];
	people_count: number;
	project: {
		id: string;
		name: string;
		/** People in the project, the owner included; null when it couldn't be counted. */
		member_count: number | null;
		/** The private Workspace has no members: sharing a document is the only way in. */
		is_workspace: boolean;
	};
};

/** Why an invite email did not go out (the person was still added). */
export type DocumentShareEmailSkip = 'recently_sent' | 'undeliverable' | 'send_failed';

export type DocumentShareInviteResult = {
	share: DocumentShareState;
	email_sent: boolean;
	email_skipped: DocumentShareEmailSkip | null;
};

/** A row in the home sidebar's "Shared with me". */
export type SharedWithMeDocument = {
	id: string;
	title: string;
	/** Path of the reader page, /d/<token>. */
	href: string;
	shared_by: string | null;
	shared_at: string;
};

/** How the visitor got in. */
export type SharedDocumentVia = 'link' | 'invited' | 'member';

/** What the reader page at /d/<token> renders. */
export type SharedDocumentView =
	| { status: 'not_found' }
	/** Private, and nobody is signed in. Says nothing about the document. */
	| { status: 'sign_in' }
	/** Signed in, but this address was not invited. Says nothing about the document. */
	| { status: 'no_access'; viewer_email: string | null }
	| {
			status: 'ok';
			via: SharedDocumentVia;
			title: string;
			content: string;
			updated_at: string;
			shared_by: string | null;
			link_access: DocumentShareLinkAccess;
			/** Set for people in the project: where the document opens for editing. */
			app_href: string | null;
			viewer_signed_in: boolean;
	  };
