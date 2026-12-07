// apps/web/src/lib/types/document-share.ts
//
// Sharing one document (supabase/migrations/20261207180000_document_shares.sql and
// 20261207230000_document_share_levels.sql): what the Share window, the reader page at
// /d/<token>, "Shared with me" and "Documents you've shared" pass around.

/** "Anyone with the link": off, can read, or can read and (signed in) comment. */
export type DocumentShareLinkAccess = 'off' | 'view' | 'comment';

/** What an invited person may do. */
export type DocumentShareLevel = 'view' | 'comment' | 'edit';

/** One invited person, as the document's project owner sees them. */
export type DocumentSharePerson = {
	id: string;
	email: string;
	access: DocumentShareLevel;
	invited_at: string;
	/** The last time they opened the document signed in; null until they have. */
	last_opened_at: string | null;
};

/** Someone who opened the link signed in and asked to be let in. */
export type DocumentShareRequest = {
	id: string;
	name: string;
	email: string | null;
	asked_at: string;
};

/** What the Share window shows for one document. */
export type DocumentShareState = {
	/** Only the project owner changes sharing; everyone else in the project reads this. */
	can_manage: boolean;
	link_access: DocumentShareLinkAccess;
	/** The share also opens the pages nested under this document (read only). */
	include_children: boolean;
	/** How many live pages sit under this document in the project's tree. */
	child_count: number;
	/**
	 * The document's share link. The owner gets it as soon as anything is shared; other
	 * project members only while "Anyone with the link" is on.
	 */
	url: string | null;
	/** Invited people. Emails are the owner's to see, so this is empty for everyone else. */
	people: DocumentSharePerson[];
	people_count: number;
	/** Waiting requests to open it. The owner's to see. */
	requests: DocumentShareRequest[];
	/** Archived documents can be closed up but not opened further. */
	archived: boolean;
	project: {
		id: string;
		name: string;
		/** People in the project, the owner included; null when it couldn't be counted. */
		member_count: number | null;
		/** The private Workspace has no members: sharing a document is the only way in. */
		is_workspace: boolean;
	};
};

/** Why an email did not go out (the person was still added or let in). */
export type DocumentShareEmailSkip =
	| 'recently_sent'
	| 'undeliverable'
	| 'send_failed'
	| 'daily_limit';

export type DocumentShareInviteResult = {
	share: DocumentShareState;
	email_sent: boolean;
	email_skipped: DocumentShareEmailSkip | null;
};

/** A row in the home screen's "Shared with me". */
export type SharedWithMeDocument = {
	id: string;
	title: string;
	/** Path of the reader page, /d/<token>. */
	href: string;
	access: DocumentShareLevel;
	shared_by: string | null;
	shared_at: string;
};

/** A row in "Documents you've shared" on the People tab. */
export type SharedByMeDocument = {
	document_id: string;
	title: string;
	project_id: string;
	project_name: string;
	link_access: DocumentShareLinkAccess;
	people_count: number;
	request_count: number;
	/** Where the document opens in the app. */
	app_href: string;
};

/** On the document list: a document open to someone outside its project. */
export type DocumentShareMark = {
	link_access: DocumentShareLinkAccess;
	people_count: number;
	request_count: number;
};

/** How the visitor got in. */
export type SharedDocumentVia = 'link' | 'invited' | 'member';

export type SharedDocumentPage = { id: string; title: string; depth: number };

/** What the reader page at /d/<token> renders. */
export type SharedDocumentView =
	| { status: 'not_found' }
	/** Private, and nobody is signed in. Says nothing about the document. */
	| { status: 'sign_in' }
	/** Signed in, but this address was not invited. Says nothing about the document. */
	| { status: 'no_access'; viewer_email: string | null; asked: boolean }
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
			/** The shared document and the pages under it, when those are shared too. */
			pages: SharedDocumentPage[];
			/** The page being shown; null for the shared document itself. */
			page_id: string | null;
			can_comment: boolean;
			can_edit: boolean;
			/** "Anyone with the link can comment", and the visitor still has to sign in. */
			comment_needs_sign_in: boolean;
			/** The document's own text, for an invited editor (pictures keep their app addresses). */
			editable_content: string | null;
	  };

/** A comment as a guest sees it on the reader page. */
export type SharedDocumentComment = {
	id: string;
	parent_id: string | null;
	root_id: string;
	body: string;
	created_at: string;
	author_name: string;
	mine: boolean;
};
