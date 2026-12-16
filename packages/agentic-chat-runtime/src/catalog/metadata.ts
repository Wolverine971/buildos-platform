// packages/agentic-chat-runtime/src/catalog/metadata.ts
/**
 * Tool Metadata
 *
 * Metadata describing tool capabilities, contexts, and categories.
 * Used for progressive disclosure and tool summaries.
 */

import type { ToolMetadata } from './types';

export const TOOL_METADATA: Record<string, ToolMetadata> = {
	// ============================================
	// ONTOLOGY READ TOOLS
	// ============================================

	search_all_projects: {
		summary: 'Primary broad search across all accessible projects.',
		capabilities: [
			'Returns one typed result shape across core ontology entities',
			'Best first step when project scope is unknown'
		],
		contexts: ['global', 'project'],
		timeoutMs: 45000,
		category: 'search'
	},
	explore_project: {
		summary: 'Semantic discovery of entities related to a concept or theme.',
		capabilities: [
			'Finds related entities even without keyword overlap (vector similarity)',
			'Best for gathering everything about a topic before a multi-entity change'
		],
		contexts: ['global', 'project'],
		timeoutMs: 45000,
		category: 'search'
	},
	search_buildos: {
		summary: 'Compatibility alias for broad search across accessible projects.',
		capabilities: [
			'Returns one typed result shape across core ontology entities',
			'Uses the same implementation as search_all_projects'
		],
		contexts: ['global', 'project'],
		timeoutMs: 45000,
		category: 'search'
	},
	search_project: {
		summary: 'Primary scoped search inside one project.',
		capabilities: [
			'Uses project_id for faster, narrower retrieval',
			'Returns one typed result shape across core ontology entities'
		],
		contexts: ['global', 'project'],
		timeoutMs: 45000,
		category: 'search'
	},
	list_onto_tasks: {
		summary: 'Browse recent ontology tasks with status and owning project context.',
		capabilities: [
			'Filter by project or state',
			'Returns abbreviated summaries for fast scans'
		],
		contexts: ['global', 'project'],
		category: 'search'
	},
	search_onto_tasks: {
		summary: 'Keyword search for tasks when the exact project is unknown.',
		capabilities: [
			'Matches task titles and descriptions',
			'Supports explicit OR alternatives',
			'Optional project/state filters'
		],
		contexts: ['global', 'project'],
		category: 'search'
	},
	search_onto_goals: {
		summary: 'Keyword search for goals by name or description.',
		capabilities: ['Optional project filters', 'Useful for strategic discovery'],
		contexts: ['global', 'project'],
		category: 'search',
		chatDiscovery: 'hidden'
	},
	search_onto_plans: {
		summary: 'Keyword search for plans by name or description.',
		capabilities: ['Optional project filters', 'Useful for plan discovery'],
		contexts: ['global', 'project'],
		category: 'search',
		chatDiscovery: 'hidden'
	},
	list_onto_goals: {
		summary: 'List project goals with brief descriptions.',
		capabilities: ['Filter by project', 'Highlights strategic objectives'],
		contexts: ['global', 'project'],
		category: 'search'
	},
	list_onto_plans: {
		summary: 'Show plans that organize related tasks.',
		capabilities: ['Filter by project', 'Provides plan state/type context'],
		contexts: ['global', 'project'],
		category: 'search'
	},
	list_onto_documents: {
		summary: 'List project documents (briefs, specs, context, research).',
		capabilities: [
			'Filter by project/type/state',
			'Returns concise summaries with markdown header outlines',
			'Does not return full document bodies'
		],
		contexts: ['global', 'project'],
		category: 'search'
	},
	list_onto_milestones: {
		summary: 'List project milestones with due dates and status.',
		capabilities: ['Filter by project/state', 'Highlights upcoming checkpoints'],
		contexts: ['global', 'project'],
		category: 'search'
	},
	list_onto_risks: {
		summary: 'List project risks with impact and state.',
		capabilities: ['Filter by project/state/impact', 'Highlights risk posture'],
		contexts: ['global', 'project'],
		category: 'search'
	},
	list_onto_projects: {
		summary: 'List ontology projects grouped by recent activity.',
		capabilities: ['Filter by type or state', 'Highlights facet metadata'],
		contexts: ['global', 'project'],
		category: 'search'
	},
	search_onto_projects: {
		summary: 'Keyword search across project names/descriptions.',
		capabilities: ['Focus on discovery', 'Supports state/type filters'],
		contexts: ['global', 'project'],
		category: 'search'
	},
	search_onto_documents: {
		summary: 'Keyword search for documents by title, description, or body text.',
		capabilities: [
			'Supports project/type/state filters',
			'Returns matching documents with metadata, not full bodies'
		],
		contexts: ['global', 'project'],
		category: 'search'
	},
	search_onto_milestones: {
		summary: 'Keyword search for milestones by title or description.',
		capabilities: ['Supports project/state filters', 'Helps locate timeline checkpoints'],
		contexts: ['global', 'project'],
		category: 'search',
		chatDiscovery: 'hidden'
	},
	search_onto_risks: {
		summary: 'Keyword search for risks by title or content.',
		capabilities: ['Supports project/state/impact filters', 'Fast risk discovery'],
		contexts: ['global', 'project'],
		category: 'search',
		chatDiscovery: 'hidden'
	},
	search_ontology: {
		summary: 'Compatibility fuzzy search across ontology entities with snippets.',
		capabilities: [
			'Prefer search_all_projects or search_project first',
			'Use only for older instructions or compatibility paths',
			'Accepts project scope and type filters'
		],
		contexts: ['global', 'project'],
		timeoutMs: 45000,
		category: 'search'
	},
	get_onto_project_details: {
		summary: "Load one project's own record: description, type, state, dates, and properties.",
		capabilities: [
			'For a project property that the loaded context does not already show',
			'Status and progress questions start from get_project_overview instead'
		],
		contexts: ['project'],
		timeoutMs: 45000,
		category: 'read'
	},
	get_onto_project_graph: {
		summary: 'Load the full project graph payload (all entities + edges).',
		capabilities: ['Returns full graph data', 'Use before reorganizing structure'],
		contexts: ['project'],
		timeoutMs: 45000,
		category: 'read'
	},
	get_onto_task_details: {
		summary: 'Load full task details including props and relationships.',
		capabilities: ['Validates ownership', 'Great for deep task updates'],
		contexts: ['project'],
		category: 'read'
	},
	get_onto_goal_details: {
		summary: 'Load full goal details including props.',
		capabilities: ['Validates ownership', 'Great before editing KPIs'],
		contexts: ['project'],
		category: 'read'
	},
	get_onto_plan_details: {
		summary: 'Load full plan details including props.',
		capabilities: ['Validates ownership', 'Great before editing timelines'],
		contexts: ['project'],
		category: 'read'
	},
	get_onto_document_details: {
		summary:
			'Read a document: a body up to 6000 chars comes back whole; a longer one as a preview plus its sections.',
		capabilities: ['Validates ownership', 'Use before edits or linking'],
		contexts: ['project'],
		category: 'read'
	},
	get_onto_milestone_details: {
		summary: 'Load full milestone details including due dates and state.',
		capabilities: ['Validates ownership', 'Use before edits'],
		contexts: ['project'],
		category: 'read'
	},
	get_onto_risk_details: {
		summary: 'Load full risk details including impact and mitigation info.',
		capabilities: ['Validates ownership', 'Use before edits'],
		contexts: ['project'],
		category: 'read'
	},
	get_entity_relationships: {
		summary: 'Graph traversal helper for edges between ontology entities.',
		capabilities: ['Supports direction filters', 'Useful before multi-entity analysis'],
		contexts: ['base', 'project'],
		category: 'read'
	},
	get_linked_entities: {
		summary: 'Get detailed linked entities with names, states, and descriptions.',
		capabilities: [
			'Returns full entity details',
			'Supports filtering by entity type',
			'Use when abbreviated context needs expansion'
		],
		contexts: ['base', 'project'],
		timeoutMs: 45000,
		category: 'read'
	},
	list_task_documents: {
		summary: 'List documents linked to a task via task_has_document edges.',
		capabilities: [
			'Returns documents plus edge metadata',
			'Highlights scratch vs primary',
			'Best for task workspace/document questions; skip for plain task field updates'
		],
		contexts: ['project'],
		category: 'search'
	},
	get_document_tree: {
		summary:
			"Read a project's whole document tree in one call, optionally with each document's headings.",
		capabilities: [
			'Returns every document with its folder nesting',
			'Include document metadata + unlinked docs when include_documents=true',
			'detail=skeleton shows what many documents contain (headings, section sizes) without opening them',
			'Use before organizing, grouping or auditing documents'
		],
		contexts: ['project'],
		category: 'read'
	},
	get_document_path: {
		summary: 'Get the hierarchical path (breadcrumb) for a document in the tree.',
		capabilities: [
			'Returns ancestor chain with titles',
			'Identifies document location in tree'
		],
		contexts: ['project'],
		category: 'read'
	},
	search_onto_assets: {
		summary:
			'Find project files: images (logos, screenshots, photos) and PDFs, by file name, caption, or the text in them. With a PDF asset_id, finds the pages inside it that match.',
		capabilities: [
			'Returns asset_id, kind (image or pdf), caption, and a summary',
			'For a PDF, the matching pages with a snippet each',
			"Shows the document each file is filed under, or the project's shelf"
		],
		contexts: ['project'],
		category: 'read'
	},
	get_onto_asset: {
		summary:
			'Get one project file. An image: caption, OCR text preview, where it is filed. A PDF: its contents list and a page-by-page index showing which pages have charts, pictures or scans.',
		capabilities: [
			'Bounded OCR text preview for an image',
			'Contents list and page index for a PDF',
			'Current placement in the document tree'
		],
		contexts: ['project'],
		category: 'read'
	},
	read_onto_asset_pages: {
		summary:
			'Read pages of a PDF kept in a project, a few at a time: each page’s text, plus what its chart, picture or scan shows.',
		capabilities: [
			'Up to 10 pages per call, with next_page to continue',
			'Reads a chart, diagram or scanned page the first time it is opened'
		],
		contexts: ['project'],
		category: 'read'
	},
	get_document_outline: {
		summary:
			'Get a document’s heading outline (table of contents); a short body comes back whole.',
		capabilities: [
			'Cheap relevance scan: see what a document covers',
			'Returns heading anchors for read_document_section',
			'Prefer over full document details when you only need structure'
		],
		contexts: ['project'],
		category: 'read'
	},
	read_document_section: {
		summary:
			'Read several document sections by anchor in one call, or the body from an offset (12000 chars per call).',
		capabilities: [
			'Pulls in only the relevant sections (with nested subsections)',
			'Re-parses live content so the slice is always current',
			'Continues a truncated read with offset = next_offset'
		],
		contexts: ['project'],
		category: 'read'
	},
	// Tasker 112 (2026-09-29). Jev reads this summary to decide whether a message needs
	// the tool, so it names the questions it answers in the user's terms.
	get_project_cleanup: {
		summary:
			"The project's open cleanup set from the nightly Project Review: what is out of date, stale, duplicated, or should be archived.",
		capabilities: [
			'First read for cleanup, out-of-date, or what-to-archive questions about a project',
			'Items grouped as ready to apply, needs your call, and worth knowing, with evidence records',
			'The user applies items from the AI Inbox Project cleanup card'
		],
		contexts: ['project'],
		category: 'read'
	},
	// Tasker 122 (2026-10-17): proposal cards. They change nothing themselves (the
	// user's click on the card does), so they are reads. Jev picks tools from these
	// summaries, so they name the asks in the user's words.
	propose_project_parent: {
		summary:
			'Propose nesting a project under another project, or taking it out of its parent; the user clicks the card to make the change.',
		capabilities: [
			'For asks to put, file, or move a project inside another project, or to un-nest it',
			'Checks access and the one-level nesting rule first',
			'Starts a quick duplicate check of the two projects'
		],
		contexts: ['global'],
		category: 'read'
	},
	propose_move_to_project: {
		summary:
			'Propose moving documents (with the documents nested inside them) and tasks into a different project; the user clicks the card to move them and can undo.',
		capabilities: [
			'For asks to move, transfer, or put a document, folder, or task into another project',
			'A folder brings everything nested inside it: pass only the folder',
			'Checks the user can edit both projects and the items are still there',
			'Nothing moves until the user clicks the card'
		],
		contexts: ['global', 'project'],
		category: 'read'
	},
	draft_artifact: {
		summary:
			'Make or change an artifact: an interactive page for this project (dashboard, status page, timeline, chart, decision helper, quiz, calculator), written by a page writer and shown on a card the user can save. Only when the user asks for one.',
		capabilities: [
			'For asks that name an artifact, page, dashboard, chart or visual, or want something interactive to look at or click through',
			'Not for questions, summaries, plans, notes or written updates: answer in chat or use a document',
			'For asks to change, fix, restyle or add to a page that was made earlier in this chat or saved in this project',
			"Can build the page on this project's tasks, milestones, goals and plans, with totals worked out for it",
			'You give a short brief or the change; you do not write the page',
			'Nothing is saved until the user clicks the card'
		],
		contexts: ['project'],
		category: 'read'
	},
	propose_document_tree: {
		summary:
			"Propose reorganizing a project's documents: create folders and move many documents in one step; the user approves on a card and can undo.",
		capabilities: [
			'For asks to organize, group, tidy, sort or restructure documents, or to make folders',
			'One call covers new folders (nested too) and every move, instead of one move per document',
			'Checks the plan against the current tree and explains what is wrong with it',
			'Nothing moves until the user clicks the card'
		],
		contexts: ['project'],
		category: 'read'
	},
	propose_document_changes: {
		summary:
			'Propose changing the text of several documents at once (rewrite, create, archive); each is drafted separately against the sources you name and the user approves all of them on one card.',
		capabilities: [
			'For asks to update, clean up, trim, refresh or bring up to date two or more documents, or a whole folder of them',
			'For asks to check documents against other documents, such as research in a parent project',
			'You name the documents and their sources; you do not write the new text yourself',
			'Nothing is saved until the user clicks the card, and they can undo'
		],
		contexts: ['project'],
		category: 'read'
	},
	propose_project_combine: {
		summary:
			'Propose combining (merging) a whole project into another; the user clicks the card to run it.',
		capabilities: [
			'For asks to merge, combine, or fold two projects into one',
			'Shows what moves, who loses access, and blockers such as upcoming events',
			'Starts a quick duplicate check of the two projects'
		],
		contexts: ['global'],
		category: 'read'
	},
	// Tasker 146 (2026-10-23): the Workspace (loose notes, docs and tasks). The agent
	// suggests and never files; the propose_* cards are reads and only the user's
	// click moves or creates anything. Jev picks tools from these summaries.
	list_workspace_suggestions: {
		summary:
			"Open suggestions for the user's Workspace: loose items that belong in a project, or groups that look like a new project.",
		capabilities: [
			'For asks like what should I do with my loose notes, or anything here that should be a project',
			'Items resolved to titles; items no longer in the Workspace are left out'
		],
		contexts: ['global'],
		category: 'read'
	},
	propose_workspace_filing: {
		summary:
			'Propose filing loose Workspace notes, docs or tasks into a project; the user clicks the card to move them.',
		capabilities: [
			'For asks to file, move, or put loose Workspace items into a project',
			'Checks the items are still loose and the project can take them',
			'Can answer an open Workspace suggestion'
		],
		contexts: ['global'],
		category: 'read'
	},
	propose_workspace_project: {
		summary:
			'Propose starting a new project from loose Workspace items; the user clicks the card to create it.',
		capabilities: [
			'For asks to turn or group loose Workspace items into a project',
			'Checks the items are still loose',
			'Can answer an open Workspace suggestion'
		],
		contexts: ['global'],
		category: 'read'
	},

	// ============================================
	// CALENDAR TOOLS
	// ============================================

	list_calendar_events: {
		summary:
			'Read Google and BuildOS calendars to list events or find available meeting times.',
		capabilities: [
			'Checks availability with slot_minutes and optional buffer_minutes',
			'Supports explicit time ranges with time_min/time_max',
			'Merges Google + ontology events',
			'Supports pagination with limit/offset'
		],
		contexts: ['global', 'project'],
		category: 'read'
	},
	get_calendar_event_details: {
		summary: 'Fetch detailed info for a specific calendar event.',
		capabilities: ['Supports ontology or Google event ids'],
		contexts: ['global', 'project'],
		category: 'read'
	},
	create_calendar_event: {
		summary: 'Create a calendar event and optionally sync to Google.',
		capabilities: ['Supports project or user scope', 'Optionally links to tasks'],
		contexts: ['global', 'project'],
		category: 'write'
	},
	update_calendar_event: {
		summary: 'Update a calendar event (ontology or Google).',
		capabilities: ['Updates titles, times, and descriptions', 'Syncs to Google when linked'],
		contexts: ['global', 'project'],
		category: 'write'
	},
	delete_calendar_event: {
		summary: 'Delete a calendar event (ontology or Google).',
		capabilities: ['Deletes ontology events and mirrors to Google if linked'],
		contexts: ['global', 'project'],
		category: 'write'
	},
	get_project_calendar: {
		summary: 'Fetch the project calendar mapping and settings.',
		capabilities: ['Returns calendar id, color, and sync state'],
		contexts: ['project'],
		category: 'read'
	},
	set_project_calendar: {
		summary: 'Create or update the project calendar configuration.',
		capabilities: ['Creates calendars after connect', 'Updates name/color/sync'],
		contexts: ['project'],
		category: 'write'
	},

	// ============================================
	// EMAIL (GMAIL) READ TOOLS — Tier 1, read-only
	// Available for user-owned, explicitly connected Gmail accounts.
	// ============================================

	get_external_account_status: {
		summary:
			'Check an exact address for connected Gmail inbox and Google Calendar capabilities.',
		capabilities: [
			'Matches an exact email address across Gmail and Google Calendar connections',
			'Returns separate connection health and usable capabilities',
			'Does not read inbox or calendar content'
		],
		contexts: ['global', 'project'],
		category: 'read'
	},
	request_email_account_connection: {
		summary: 'Request a user-clicked Google OAuth handoff for read-only Gmail access.',
		capabilities: [
			'Requires explicit user confirmation for the exact address',
			'Returns a browser client action; never receives Google credentials',
			'Reuses the existing connection for reconnects and avoids duplicate connections'
		],
		contexts: ['global', 'project'],
		category: 'write'
	},
	list_email_accounts: {
		summary: 'List connected Gmail accounts BuildOS can read (read-only, no Gmail call).',
		capabilities: [
			'Returns connection_id, label, address, and status per account',
			'Call first to obtain the connection_ids other email tools require',
			'Surfaces accounts needing reconnection'
		],
		contexts: ['global', 'project'],
		category: 'read'
	},
	search_email_messages: {
		summary:
			'Search connected Gmail accounts (read-only) with account provenance and deep links.',
		capabilities: [
			'Requires explicit connection_ids from list_email_accounts',
			'Bounded multi-account Gmail search with per-account status',
			'Returns untrusted-content-wrapped snippets, never raw HTML'
		],
		contexts: ['global', 'project'],
		timeoutMs: 30000,
		category: 'read'
	},
	scan_email_inbox: {
		summary:
			'Scan recent inbox mail (read-only) and return only the emails relevant to a project or question, each scored 0-100%.',
		capabilities: [
			'Scans every connected account by default; no list_email_accounts call needed',
			'A fast classifier scores every email; emails already scored for the same question are skipped',
			'In a project chat the project context is automatic; omit looking_for for general project questions',
			'Returns relevant emails with scores, body openings for the top few, and counts of the rest'
		],
		contexts: ['global', 'project'],
		timeoutMs: 30000,
		category: 'read'
	},
	get_email_message: {
		summary: 'Read one sanitized Gmail message by connection_id + message_id (read-only).',
		capabilities: [
			'Returns sanitized plain text wrapped as untrusted external data',
			'Includes account provenance and an Open-in-Gmail deep link',
			'Bounded body length; never returns raw MIME'
		],
		contexts: ['global', 'project'],
		timeoutMs: 30000,
		category: 'read'
	},

	// ============================================
	// ONTOLOGY WRITE TOOLS
	// ============================================

	create_onto_project: {
		summary: 'Create a new project: the project record and its starting Context document.',
		capabilities: [
			'For asks to start, set up, or create a project',
			'Goals and tasks for the new project are created afterwards with their own tools'
		],
		contexts: ['project_create', 'project'],
		category: 'write'
	},
	create_onto_task: {
		summary: 'Add a new task within a project/plan.',
		capabilities: [
			'Sets priority/state/plan links',
			'Supports assignee actor IDs or @handle resolution',
			'Accepts metadata props'
		],
		contexts: ['project'],
		category: 'write'
	},
	create_onto_goal: {
		summary: 'Record a new goal aligned to the current project.',
		capabilities: ['Supports type classification', 'Stores KPI metadata'],
		contexts: ['project'],
		category: 'write'
	},
	create_onto_plan: {
		summary: 'Add execution plans that turn goals or milestones into taskable timelines.',
		capabilities: [
			'Assigns type/state',
			'Stores a detailed plan body',
			'Accepts props for richer context'
		],
		contexts: ['project'],
		category: 'write'
	},
	create_onto_document: {
		summary:
			"Create a document or note (note, brief, spec, research) in a project or the user's Workspace.",
		capabilities: [
			'For asks to save, write down, or keep a note or document',
			'Stores body markdown/props',
			'Supports tree placement via parent_id/position'
		],
		contexts: ['project'],
		category: 'write'
	},
	create_onto_milestone: {
		summary: 'Create a milestone checkpoint and link it to project goals.',
		capabilities: ['Supports due dates/state', 'Supports parent/connections'],
		contexts: ['project'],
		category: 'write'
	},
	create_onto_risk: {
		summary: 'Create a risk with impact/probability and mitigation context.',
		capabilities: ['Supports impact/state/probability', 'Supports parent/connections'],
		contexts: ['project'],
		category: 'write'
	},
	update_onto_asset: {
		summary:
			'Name or rename a project image (e.g. a logo attached in chat) and file it under a project document.',
		capabilities: [
			'Sets the display caption and alt text',
			"Files the image under one document, or back on the project's Images shelf"
		],
		contexts: ['project'],
		category: 'write'
	},
	move_document_in_tree: {
		summary: 'Move or insert a document within the project doc_structure.',
		capabilities: [
			'Nests documents under a new parent',
			'Adds unlinked documents into the tree',
			'Reorders siblings by position'
		],
		contexts: ['project'],
		category: 'write'
	},
	create_task_document: {
		summary: 'Attach an existing document to a task as one of its working documents.',
		capabilities: [
			'For asks to link or attach a document to a task',
			'Does not create a new document'
		],
		contexts: ['project'],
		category: 'write'
	},
	link_onto_entities: {
		summary: 'Create a relationship edge between two ontology entities.',
		capabilities: [
			'Normalizes edge direction',
			'Validates ownership and project scope',
			'Use for plans/goals/milestones/tasks/docs/risks'
		],
		contexts: ['project'],
		category: 'write'
	},
	unlink_onto_edge: {
		summary: 'Remove a relationship edge by ID.',
		capabilities: ['Deletes a single edge', 'Validates ownership before removal'],
		contexts: ['project'],
		category: 'write'
	},
	reorganize_onto_project_graph: {
		summary:
			'Reorganize a subset of a project graph from a node-centric structure (excludes documents).',
		capabilities: [
			'Reparents containment edges',
			'Rebuilds auto-managed semantics',
			'Supports dry-run previews',
			'Documents are managed only via doc_structure'
		],
		contexts: ['project'],
		category: 'write'
	},
	update_onto_task: {
		summary:
			'Modify task status, assignment, or metadata, or archive a task without completing it.',
		capabilities: [
			'Supports partial updates',
			'Validates ownership',
			'Append or LLM-merge description updates safely',
			'Supports assignment updates via actor IDs or @handles'
		],
		contexts: ['project'],
		category: 'write'
	},
	move_onto_task: {
		summary: 'Move a standalone task between two writable projects.',
		capabilities: [
			'Preserves task identity and comments',
			'Checks source and destination write access',
			'Previews relationship, task-link, and assignee impact before destructive changes',
			'Uses a stale-safe confirmation token when user approval is required'
		],
		// Intentionally not part of a default context surface. The fast selector
		// hot-loads it for task-transfer intent and tool_search can discover it.
		contexts: [],
		category: 'write'
	},
	update_onto_project: {
		summary: 'Update project headline details, state, timeline, and facets.',
		capabilities: [
			'Change states/facets',
			'Clear or set timeline dates',
			'Accepts partial updates'
		],
		contexts: ['project'],
		category: 'write'
	},
	update_onto_goal: {
		summary:
			'Modify goal details (priority, target date, KPIs), or archive a goal without achieving it.',
		capabilities: [
			'Supports partial updates',
			'Validates ownership',
			'Append or LLM-merge description updates safely'
		],
		contexts: ['project'],
		category: 'write'
	},
	update_onto_plan: {
		summary: 'Modify plan details (body, state, dates, metadata).',
		capabilities: [
			'Supports partial updates',
			'Validates ownership',
			'Append or LLM-merge description/body updates safely'
		],
		contexts: ['project'],
		category: 'write'
	},
	update_onto_document: {
		summary:
			'Edit an existing document in place, including specific lines, sections or metadata.',
		capabilities: [
			'Supports partial updates',
			'Validates ownership',
			'Replace or append under multiple headings in one section_edits array'
		],
		contexts: ['project'],
		category: 'write',
		// merge_llm has its own 25s editor deadline and then may need to perform a
		// safe append plus the final PATCH. Leave enough outer room for that fallback.
		timeoutMs: 45000
	},
	tag_onto_entity: {
		summary: 'Notify (ping) project members about a task, goal, or document.',
		capabilities: [
			'For asks to tag, ping, or notify a collaborator about a specific item',
			'Sends a notification only; never edits the item'
		],
		contexts: ['project'],
		category: 'write'
	},
	update_onto_milestone: {
		summary: 'Modify milestone title, due date, state, or metadata.',
		capabilities: ['Supports partial updates', 'Validates ownership'],
		contexts: ['project'],
		category: 'write'
	},
	update_onto_risk: {
		summary: 'Modify risk status, impact, probability, or mitigation info.',
		capabilities: ['Supports partial updates', 'Validates ownership'],
		contexts: ['project'],
		category: 'write'
	},
	delete_onto_project: {
		summary: 'Delete an ontology project workspace.',
		capabilities: ['Validates ownership', 'Irreversible delete'],
		contexts: ['project'],
		category: 'write'
	},
	delete_onto_task: {
		summary: 'Remove a task and associated edges.',
		capabilities: ['Validates ownership', 'Irreversible delete'],
		contexts: ['project'],
		category: 'write'
	},
	delete_onto_document: {
		summary: 'Remove a document and associated edges.',
		capabilities: ['Validates ownership', 'Irreversible delete'],
		contexts: ['project'],
		category: 'write'
	},
	delete_onto_milestone: {
		summary: 'Remove a milestone and associated edges.',
		capabilities: ['Validates ownership', 'Irreversible delete'],
		contexts: ['project'],
		category: 'write'
	},
	delete_onto_risk: {
		summary: 'Remove a risk and associated edges.',
		capabilities: ['Validates ownership', 'Irreversible delete'],
		contexts: ['project'],
		category: 'write'
	},
	delete_onto_goal: {
		summary: 'Remove a goal from the project graph.',
		capabilities: ['Validates ownership', 'Irreversible delete'],
		contexts: ['project'],
		category: 'write'
	},
	delete_onto_plan: {
		summary: 'Delete a plan container while leaving tasks untouched.',
		capabilities: ['Validates ownership', 'Irreversible delete'],
		contexts: ['project'],
		category: 'write'
	},

	// ============================================
	// UTILITY TOOLS
	// ============================================

	get_field_info: {
		summary: 'Schema helper that explains entity fields, enums, and valid values.',
		capabilities: ['Provides enum values & examples', 'Great for structured updates'],
		contexts: ['base', 'global', 'project_create', 'project'],
		category: 'utility'
	},
	get_workspace_overview: {
		summary: 'Return a BuildOS-native status summary across all accessible projects.',
		capabilities: [
			'Includes overall and per-project task, document, plan, goal, and collaborator counts',
			'Lists the Workspace (loose notes, docs and tasks) apart; it never counts as a project',
			'Highlights active, blocked, overdue, and due-soon work across projects',
			'Includes next milestones, upcoming events, and recent changes per project',
			'Preferred first step for broad status questions across projects'
		],
		contexts: ['base', 'global', 'project'],
		category: 'read'
	},
	get_project_overview: {
		summary: 'Return a BuildOS-native status summary for one project by ID or name query.',
		capabilities: [
			'Resolves a named project when the exact ID is not yet known',
			'Includes task, document, plan, goal, and collaborator counts',
			'Highlights top active tasks, milestones, risks, upcoming events, recent changes, and active collaborators',
			'Preferred first step for project status questions'
		],
		contexts: ['base', 'global', 'project'],
		category: 'read'
	},
	search_user_contacts: {
		summary: 'Search user-owned contact memory by name, relationship, and method metadata.',
		capabilities: [
			'Returns redacted method values by default',
			'Supports method_type and relationship filtering',
			'Can include archived contacts when requested'
		],
		contexts: ['base', 'global', 'project_create', 'project'],
		category: 'search'
	},
	upsert_user_contact: {
		summary: 'Create or update a contact with conflict-safe method upsert.',
		capabilities: [
			'Matches by strong method hash before name fallback',
			'Adds/updates multiple contact methods in one call',
			'Stores sensitivity and usage_scope controls'
		],
		contexts: ['base', 'global', 'project_create', 'project'],
		category: 'write'
	},
	list_user_contact_candidates: {
		summary: 'List contact merge candidates for user confirmation flows.',
		capabilities: [
			'Supports pending and resolved candidate statuses',
			'Includes both primary and secondary contact payloads',
			'Returns redacted methods by default'
		],
		contexts: ['base', 'global', 'project_create', 'project'],
		category: 'read'
	},
	resolve_user_contact_candidate: {
		summary: 'Resolve ambiguous contact merge candidates using explicit user clarification.',
		capabilities: [
			'Supports confirmed_merge, rejected, and snoozed actions',
			'Performs contact merge when confirmed',
			'Audit-ready merge resolution'
		],
		contexts: ['base', 'global', 'project_create', 'project'],
		category: 'write'
	},
	link_user_contact: {
		summary: 'Link a contact to profile documents/fragments or ontology entities.',
		capabilities: [
			'Supports profile_document, profile_fragment, onto_actor, and onto_entity links',
			'Attaches contact context to project entities',
			'Stores link metadata for downstream retrieval'
		],
		contexts: ['base', 'global', 'project_create', 'project'],
		category: 'write'
	},
	list_corsair_mcp_tools: {
		summary: 'List tools exposed by the connected Corsair remote MCP server.',
		capabilities: [
			'Initializes the remote MCP session',
			'Returns advertised tool names and input schemas',
			'Reports OAuth/Bearer auth requirements when credentials are missing'
		],
		contexts: ['base', 'global', 'project'],
		timeoutMs: 25000,
		category: 'read'
	},
	call_corsair_mcp_tool: {
		summary: 'Call a tool on the connected Corsair remote MCP server.',
		capabilities: [
			'Uses the MCP tools/call method',
			'Accepts exact remote tool names and schema-matching arguments',
			'Returns structured MCP content from Corsair'
		],
		contexts: ['base', 'global', 'project'],
		timeoutMs: 30000,
		category: 'write'
	},
	web_search: {
		summary:
			'Live web discovery plus BuildOS-fetched source evidence. Findings are not automatically saved as project documents.',
		capabilities: [
			'Uses versioned live-web discovery with Advanced depth by default',
			'Optional domain allow/deny lists',
			'Returns ranked sources and snippets; use web_visit to read promising pages',
			'Returns bounded snippets plus versioned source-page evidence for BuildOS synthesis',
			'Carries stable page-version and evidence-chunk citation coordinates when available',
			'Pair it with a document write to keep findings as project knowledge'
		],
		contexts: ['base', 'global', 'project_create', 'project'],
		timeoutMs: 60000,
		category: 'search'
	},
	web_visit: {
		summary: 'Read one specific public web page by URL and return its text.',
		capabilities: [
			'Best for reading a page the user linked or a search returned',
			'Pairs with web_search for discovery'
		],
		contexts: ['base', 'global', 'project_create', 'project'],
		timeoutMs: 60000,
		category: 'read'
	},
	web_navigate: {
		summary:
			"Click through a website's own links toward a goal and return the page that answers it.",
		capabilities: [
			'Finds pages linked from a known page: event details, bids, pricing, docs sections',
			'A fast decision model picks each link; no URL is ever guessed',
			'Honors robots.txt and paces requests per site',
			'Falls back to a rendering crawler for bot-walled or JavaScript-only pages',
			'Returns goal-relevant passages plus the path taken'
		],
		contexts: ['base', 'global', 'project_create', 'project'],
		timeoutMs: 60000,
		category: 'read'
	},
	get_buildos_overview: {
		summary:
			'High-level BuildOS overview covering mission, architecture, and documentation map.',
		capabilities: [
			'Explains platform pillars',
			'Lists doc entry points',
			'Clarifies architecture responsibilities'
		],
		contexts: ['base', 'global', 'project_create', 'project'],
		category: 'utility'
	},
	get_buildos_usage_guide: {
		summary: 'Step-by-step BuildOS usage playbook for onboarding, planning, and automation.',
		capabilities: [
			'Describes workflows (captured context -> ontology -> scheduling)',
			'Highlights prop inference + calendar actions',
			'Suggests follow-up tool calls'
		],
		contexts: ['base', 'global', 'project_create', 'project'],
		category: 'utility'
	},
	delegate_task: {
		summary:
			'Hand a project change to a background agent that stages it for the user to review.',
		capabilities: [
			'Only for asks to do work in the background or to stage a change set for review',
			'Stages the changes; nothing is applied until the user approves'
		],
		contexts: ['global', 'project'],
		timeoutMs: 30000,
		category: 'write'
	},
	commit_change_set: {
		summary: 'Apply or reject staged changes from a review Agent Run.',
		capabilities: [
			'Applies approved staged changes after user confirmation',
			'Supports per-change approve/reject decisions',
			'Returns applied, failed, and rejected change counts'
		],
		contexts: ['global', 'project'],
		timeoutMs: 60000,
		category: 'write'
	},

	// ============================================
	// TABLE TOOLS (BuildOS Tables, 2026-10-04)
	// ============================================
	// A table is a document (type document.table). Jev picks tools from these
	// summaries, so they name the jobs in the user's words: rows of things being
	// tracked, "which ones", counts and totals, filling a column, adding rows.
	get_onto_table_details: {
		summary:
			'Open a table (rows of tracked things like applications, leads, expenses): its columns, row count, totals, and first rows.',
		capabilities: [
			'First read for any question or change about a table',
			'Returns row handles (r12) used to address rows'
		],
		contexts: ['global', 'project'],
		category: 'read'
	},
	read_table_rows: {
		summary:
			'Filter, sort, group, count, and total the rows of a table ("which ones haven\'t heard back", "group by status").',
		capabilities: [
			'Structured filters, sort, paging, group_by, and aggregates (count, sum, avg, min, max)',
			'Use for every count or total instead of computing from rows'
		],
		contexts: ['global', 'project'],
		category: 'read'
	},
	create_onto_table: {
		summary:
			'Create a table with typed columns and starting rows, or from pasted CSV, to track a list of things in a project.',
		capabilities: [
			'Typed columns: text, number, date, select, checkbox, url, email, link',
			'Saves research results or a pasted spreadsheet as a table in one call'
		],
		contexts: ['project'],
		category: 'write'
	},
	update_onto_table: {
		summary:
			"Change a table's columns (add a column, rename, change type or choices, delete), title, or description; fill question columns; archive it.",
		capabilities: [
			'Column changes by name in one call',
			'Starts a per-row fill of question columns'
		],
		contexts: ['project'],
		category: 'write'
	},
	update_onto_table_rows: {
		summary:
			'Add rows, fill or change cells, or delete rows in a table, with sources for researched values.',
		capabilities: [
			'Up to 200 rows per call, addressed by row handle (r12) and column name',
			'Records the sources behind researched cell values; every change can be undone'
		],
		contexts: ['project'],
		category: 'write'
	},
	// Personal knowledge graph (2026-11-16, tasker 160). The user's own graph of people,
	// organizations, websites, channels, videos and topics; not a project.
	search_knowledge: {
		summary:
			"Look up people, companies, websites, YouTube channels and videos in the user's personal knowledge graph (contacts, past research).",
		capabilities: [
			'For asks like who is X, do I know anyone at Y, what do we know about this company or video',
			'Matches names, aliases, emails, domains, handles and URLs'
		],
		contexts: ['global', 'project'],
		category: 'search'
	},
	get_knowledge_entity: {
		summary:
			'Read everything known about one person, company, website, channel or video: facts with sources, relationships, and whether the user knows them.',
		capabilities: [
			'Facts with source links, incoming relationships (who works there, who features them)',
			'Linked BuildOS tasks, documents and projects'
		],
		contexts: ['global', 'project'],
		category: 'read'
	},
	query_knowledge: {
		summary:
			'List people or things by following relationships in the knowledge graph, e.g. people the user knows who work at a company.',
		capabilities: [
			'Who do I know at X, which videos feature Y, people in a city',
			'Returns requested fields per row with coverage of what is missing'
		],
		contexts: ['global', 'project'],
		category: 'read'
	},
	record_knowledge: {
		summary:
			"Save people, companies, websites, channels or videos and cited facts to the user's private knowledge graph.",
		capabilities: [
			'For asks to remember, save or note who someone is, where they work, contact details',
			'Saves researched facts with their source url and quote'
		],
		contexts: ['global', 'project'],
		category: 'write'
	},
	enrich_knowledge: {
		summary:
			'Start paid background web research to fill in missing facts about specific people, companies, channels or videos.',
		capabilities: [
			'For asks to find out more, look up, or research someone or something saved in the knowledge graph',
			'Runs in the background with a daily spending cap'
		],
		contexts: ['global', 'project'],
		category: 'write'
	},
	// Guided search (2026-11-22): inside the graph, then outward one hop at a time.
	find_in_knowledge: {
		summary:
			"Search the user's knowledge graph for people who fit a question with a fuzzy part, and report which details about them are missing.",
		capabilities: [
			'Who do I know near a place who works in a field, who do we have at a company, whose phone or email is missing',
			'Judges every person against each part of the question: yes, no, or not recorded',
			'Returns people the user can select to search further'
		],
		contexts: ['global', 'project'],
		category: 'search'
	},
	explore_knowledge: {
		summary:
			'Search the web for people, companies and places that fit what the user is looking for, save them to the knowledge graph with sources, and return them to pick from.',
		capabilities: [
			'For asks to look outside BuildOS, extend a search outward, find companies or people the user does not have yet',
			'For going further from entries the user selected: the people running a company, more about a person, what is in a place',
			'One hop per call, at most three hops out from the question'
		],
		contexts: ['global', 'project'],
		timeoutMs: 60000,
		category: 'search'
	},
	// Knowledge in shared projects (2026-11-18, tasker 168): other members' entries.
	get_project_knowledge_lens: {
		summary:
			'See what other members of a shared project know about the people and organizations named in its tasks and documents, labelled by who shared it.',
		capabilities: [
			'For asks like who does everyone on this project know, what does my teammate have on this person',
			'Shows shared facts, counts of details the owner has not shared, and whether an ask is waiting'
		],
		contexts: ['global', 'project'],
		category: 'read'
	},
	request_knowledge_access: {
		summary:
			'Ask the project member who holds a person or organization entry to share its contact details or more with the user.',
		capabilities: [
			"Sends one ask in the user's name; the owner decides in BuildOS",
			'Never shares anything by itself'
		],
		contexts: ['global', 'project'],
		category: 'write'
	},
	// Reach reads (2026-12-05). Mounted only when the web's AGENTIC_CHAT_REACH_TOOLS_ENABLED
	// flag is on, so discovery never offers them on its own.
	open_item: {
		summary:
			'Open any one thing by its id, whatever kind it is, with where it sits and what is inside it.',
		capabilities: [
			'Works for a project, goal, plan, milestone, task, document, risk, calendar event or knowledge entry',
			'Returns the chain of parents, and the items directly under a goal, plan or milestone'
		],
		contexts: ['global', 'project'],
		category: 'read',
		chatDiscovery: 'hidden'
	},
	list_items: {
		summary:
			'List tasks, documents, goals, plans or milestones under any place, with filters and an exact total.',
		capabilities: [
			'Under a project and its sub-projects, a goal, plan, milestone or folder, or everything',
			'Filter tasks by open, done or overdue, by assigned to me, and by due date; each row says where it sits'
		],
		contexts: ['global', 'project'],
		category: 'search',
		chatDiscovery: 'hidden'
	},
	// Saved texts (2026-12-15, tasker 178). Mounted per chat by the web, only in a chat that
	// has a saved text, so discovery never offers it on its own.
	read_saved_text: {
		summary: 'Read text the user pasted or attached earlier in this chat, whole or by part.',
		capabilities: [
			'Returns up to 12,000 characters a call, the whole text when it fits',
			'Finds up to 5 passages that contain given words, with their part numbers'
		],
		contexts: ['global', 'project'],
		category: 'read',
		chatDiscovery: 'hidden'
	}
};
