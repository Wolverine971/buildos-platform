// packages/shared-types/src/database.schema.ts
// Generated on: 2026-12-16T13:41:06.503Z

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type DatabaseSchema = {
	account_deletion_requests: {
		attempt_count: number;
		billing_cancellation_error: string | null;
		billing_cancellation_status: string;
		billing_subscription_ids: string[];
		completed_at: string | null;
		created_at: string;
		id: string;
		last_error: string | null;
		lease_expires_at: string | null;
		next_attempt_at: string | null;
		posthog_deletion_status: string | null;
		processing_started_at: string | null;
		requested_at: string;
		scheduled_for: string;
		status: string;
		updated_at: string;
		user_id: string;
	};
	admin_analytics: {
		created_at: string;
		date: string;
		id: string;
		metadata: Json | null;
		metric_name: string;
		metric_value: number;
	};
	admin_users: {
		created_at: string;
		granted_at: string | null;
		granted_by: string | null;
		user_id: string;
	};
	agent_call_bootstrap_links: {
		created_at: string;
		expires_at: string;
		external_agent_caller_id: string;
		id: string;
		last_accessed_at: string | null;
		payload: NonNullable<Json>;
		setup_token_hash: string;
		updated_at: string;
		user_id: string;
	};
	agent_call_sessions: {
		direction: string;
		ended_at: string | null;
		external_agent_caller_id: string;
		granted_scope: NonNullable<Json>;
		id: string;
		metadata: NonNullable<Json>;
		rejection_reason: string | null;
		requested_scope: NonNullable<Json>;
		started_at: string;
		status: string;
		updated_at: string;
		user_buildos_agent_id: string;
		user_id: string;
	};
	agent_call_tool_executions: {
		agent_call_session_id: string;
		args: NonNullable<Json>;
		completed_at: string | null;
		created_at: string;
		entity_id: string | null;
		entity_kind: string | null;
		error_payload: Json | null;
		external_agent_caller_id: string;
		id: string;
		idempotency_key: string | null;
		op: string;
		response_payload: Json | null;
		started_at: string;
		status: string;
		updated_at: string;
		user_id: string;
	};
	agent_chat_media_events: {
		asset_id: string | null;
		checksum_sha256: string | null;
		content_type: string | null;
		created_at: string;
		event_type: string;
		external_agent_caller_id: string | null;
		file_size_bytes: number | null;
		id: string;
		media_type: string;
		message_id: string | null;
		metadata: NonNullable<Json>;
		project_id: string | null;
		session_id: string | null;
		source: string;
		user_id: string;
	};
	agent_oauth_access_tokens: {
		client_id: string;
		created_at: string;
		expires_at: string;
		external_agent_caller_id: string;
		grant_id: string;
		id: string;
		last_used_at: string | null;
		resource: string;
		revoked_at: string | null;
		scope: string;
		token_hash: string;
		token_prefix: string;
		updated_at: string;
		user_id: string;
	};
	agent_oauth_authorization_codes: {
		client_id: string;
		code_challenge: string;
		code_challenge_method: string;
		code_hash: string;
		created_at: string;
		expires_at: string;
		external_agent_caller_id: string;
		grant_id: string;
		id: string;
		policy_snapshot: Json | null;
		redirect_uri: string;
		resource: string;
		scope: string;
		updated_at: string;
		used_at: string | null;
		user_id: string;
	};
	agent_oauth_clients: {
		allowed_scopes: NonNullable<Json>;
		client_id: string;
		client_name: string;
		client_secret_hash: string | null;
		client_type: string;
		client_uri: string | null;
		created_at: string;
		id: string;
		logo_uri: string | null;
		metadata: NonNullable<Json>;
		redirect_uris: NonNullable<Json>;
		registration_source: string;
		status: string;
		updated_at: string;
	};
	agent_oauth_grants: {
		allowed_ops: NonNullable<Json>;
		allowed_project_ids: Json | null;
		client_id: string;
		client_profile_id: string;
		created_at: string;
		external_agent_caller_id: string;
		id: string;
		last_used_at: string | null;
		project_scope_mode: string;
		resource: string;
		scope: string;
		scope_mode: string;
		status: string;
		updated_at: string;
		user_id: string;
	};
	agent_oauth_refresh_tokens: {
		client_id: string;
		created_at: string;
		expires_at: string;
		external_agent_caller_id: string;
		family_id: string;
		grant_id: string;
		id: string;
		resource: string;
		revoked_at: string | null;
		rotated_from_id: string | null;
		scope: string;
		token_hash: string;
		token_prefix: string;
		updated_at: string;
		used_at: string | null;
		user_id: string;
	};
	agent_operatives: {
		allowed_ops: string[] | null;
		budgets: NonNullable<Json>;
		context_type: string;
		created_at: string;
		expected_output: string | null;
		goal: string;
		id: string;
		instructions: string | null;
		label: string;
		last_run_at: string | null;
		last_run_id: string | null;
		next_run_at: string | null;
		project_id: string | null;
		review_required: boolean;
		schedule_day_of_week: number | null;
		schedule_enabled: boolean;
		schedule_error: string | null;
		schedule_frequency: string | null;
		schedule_locked_at: string | null;
		schedule_time_of_day: string | null;
		schedule_timezone: string;
		scope_mode: string;
		source_session_id: string | null;
		updated_at: string;
		user_id: string;
		web_addresses: string[];
	};
	agent_permission_feature: {
		enabled: boolean;
		epoch: number;
		id: boolean;
	};
	agent_permission_grants: {
		boundary: string | null;
		caller_id: string;
		capability: string;
		created_at: string;
		epoch: number;
		grant_id: string | null;
		id: string;
		project_id: string;
		revoked_at: string | null;
		source_request_id: string | null;
		user_id: string;
	};
	agent_permission_keys: {
		boundary: string;
		caller_id: string;
		fingerprint: string;
		key: string;
		request_id: string;
	};
	agent_permission_requests: {
		before_snapshot: Json | null;
		boundary: string | null;
		caller_id: string;
		capability: string;
		created_at: string;
		decided_at: string | null;
		decision: string | null;
		epoch: number;
		expires_at: string;
		grant_id: string | null;
		id: string;
		idempotency_key: string;
		mutation: Json | null;
		project_id: string;
		reason: string | null;
		receipt: Json | null;
		reviewed_digest: string;
		status: string;
		submission: Json | null;
		submission_fingerprint: string;
		target_id: string;
		user_id: string;
	};
	agent_permission_work: {
		capability: string;
		created_at: string;
		processed_at: string | null;
		project_id: string;
		request_id: string;
		target_id: string;
	};
	agent_run_cost_entries: {
		actual_cost_usd: number | null;
		actual_units: number | null;
		attempt_key: string;
		id: string;
		leaf_run_id: string;
		metadata: NonNullable<Json>;
		operation: string;
		provider: string;
		provider_request_id: string | null;
		reconciliation_attempts: number;
		reconciliation_completed_token: string | null;
		reconciliation_last_error: string | null;
		reconciliation_lock_expires_at: string | null;
		reconciliation_lock_token: string | null;
		reconciliation_locked_at: string | null;
		reconciliation_needs_operator_at: string | null;
		reconciliation_next_attempt_at: string | null;
		reserved_at: string;
		reserved_cost_usd: number;
		reserved_units: number | null;
		resource: string;
		root_run_id: string;
		settled_at: string | null;
		status: string;
		unit_type: string | null;
		updated_at: string;
	};
	agent_run_events: {
		created_at: string;
		event_type: string;
		id: string;
		payload: NonNullable<Json>;
		run_id: string;
		seq: number | null;
	};
	agent_run_signals: {
		consumed_at: string | null;
		created_at: string;
		id: string;
		kind: string;
		payload: Json | null;
		run_id: string;
		source: string;
	};
	agent_runs: {
		allowed_ops: string[] | null;
		budgets: NonNullable<Json>;
		change_set: Json | null;
		commit_started_at: string | null;
		completed_at: string | null;
		context_type: string;
		created_at: string;
		depth: number;
		effort: string;
		error: string | null;
		execution_generation: number;
		expected_output: string | null;
		goal: string;
		id: string;
		instructions: string | null;
		label: string;
		metrics: Json | null;
		operative_id: string | null;
		orchestration_state: NonNullable<Json>;
		parent_message_id: string | null;
		parent_run_id: string | null;
		parent_session_id: string | null;
		project_id: string | null;
		result: Json | null;
		review_required: boolean;
		run_template: string;
		scope_mode: string;
		source_decision: string | null;
		source_suggestion_id: string | null;
		started_at: string | null;
		status: string;
		trigger: string;
		updated_at: string;
		user_id: string;
	};
	agent_tool_executions: {
		agent_run_id: string;
		arguments: Json | null;
		created_at: string;
		entity_id: string | null;
		entity_kind: string | null;
		error_message: string | null;
		execution_time_ms: number | null;
		gateway_op: string | null;
		id: string;
		mutation_mode: string | null;
		proposed_change_id: string | null;
		result: Json | null;
		success: boolean;
		tokens_consumed: number | null;
		tool_category: string | null;
		tool_name: string;
		user_id: string;
	};
	agentic_chat_answer_comparison_candidates: {
		answer: string;
		answer_sha256: string;
		comparison_id: string;
		created_at: string;
		id: string;
		identity: NonNullable<Json>;
		position: number;
		receipts: NonNullable<Json>;
		source_packet_sha256: string;
		user_id: string;
	};
	agentic_chat_answer_comparison_votes: {
		choice: string;
		comparison_id: string;
		label_assignment: NonNullable<Json>;
		preferred_candidate_id: string | null;
		reason: string;
		revealed_at: string | null;
		reviewer_user_id: string;
		rubric_scores: NonNullable<Json>;
		voted_at: string;
	};
	agentic_chat_answer_comparisons: {
		created_at: string;
		id: string;
		question: string;
		rubric: NonNullable<Json>;
		set_kind: string;
		source_packet: NonNullable<Json>;
		source_packet_sha256: string;
		title: string;
		user_id: string;
	};
	agentic_chat_context_snapshots: {
		cache_key: string;
		context_cache_version: number;
		context_payload: NonNullable<Json>;
		context_payload_sha256: string;
		context_type: string;
		created_at: string;
		entity_id: string | null;
		expires_at: string;
		invalidation_token: string;
		project_focus: Json | null;
		project_id: string | null;
		updated_at: string;
		user_id: string;
	};
	agentic_chat_execution_observations: {
		event_type: string;
		execution_generation: number;
		id: number;
		observation_key: string;
		observed_at: string;
		payload: NonNullable<Json>;
		phase: string;
		session_id: string;
		turn_run_id: string;
		user_id: string;
	};
	agentic_chat_prepared_prompts: {
		cache_key: string;
		consumed_at: string | null;
		context_cache_version: number;
		context_invalidation_token: string | null;
		context_payload: NonNullable<Json>;
		context_payload_sha256: string;
		context_type: string;
		conversation_summary: string | null;
		created_at: string;
		default_surface_profile: string;
		entity_id: string | null;
		expires_at: string;
		history_compressed: boolean | null;
		history_cutoff_at: string | null;
		history_for_model: NonNullable<Json>;
		history_for_model_count: number | null;
		history_strategy: string | null;
		id: string;
		nonce_sha256: string;
		prepared_surfaces: NonNullable<Json>;
		project_focus: Json | null;
		project_id: string | null;
		prompt_variant: string;
		raw_history_count: number | null;
		session_id: string | null;
		updated_at: string;
		user_id: string;
	};
	agentic_chat_specialist_drafts: {
		draft: NonNullable<Json>;
		draft_hash: string;
		id: string;
		revision: number;
		updated_at: string;
		user_id: string;
	};
	agentic_chat_specialist_recommendations: {
		attempt_token: string;
		created_at: string;
		expires_at: string;
		finished_at: string | null;
		id: string;
		input: NonNullable<Json>;
		input_hash: string;
		project_id: string;
		question: string;
		result: Json | null;
		result_hash: string | null;
		user_id: string;
	};
	agentic_chat_specialist_versions: {
		created_at: string;
		draft_id: string;
		draft_revision: number;
		name: string;
		snapshot: NonNullable<Json>;
		snapshot_hash: string;
		user_id: string;
		version: number;
	};
	auth_handoff_codes: {
		code_hash: string;
		consumed_at: string | null;
		created_at: string;
		created_ip: string | null;
		expires_at: string;
		id: string;
		next_path: string | null;
		user_agent: string | null;
		user_id: string;
	};
	beta_event_attendance: {
		attended: boolean | null;
		created_at: string;
		event_feedback: string | null;
		event_id: string | null;
		event_rating: number | null;
		id: string;
		joined_at: string | null;
		left_at: string | null;
		member_id: string | null;
		rsvp_at: string | null;
		rsvp_status: string | null;
		user_id: string | null;
	};
	beta_events: {
		agenda: string | null;
		created_at: string;
		created_by: string | null;
		duration_minutes: number | null;
		event_description: string | null;
		event_status: string | null;
		event_timezone: string | null;
		event_title: string;
		event_type: string | null;
		id: string;
		max_attendees: number | null;
		meeting_link: string | null;
		meeting_notes: string | null;
		recording_url: string | null;
		scheduled_at: string;
		updated_at: string;
	};
	beta_feature_votes: {
		created_at: string | null;
		feedback_id: string | null;
		id: string;
		member_id: string | null;
		vote_type: string | null;
	};
	beta_feedback: {
		created_at: string | null;
		declined_reason: string | null;
		feature_area: string | null;
		feedback_description: string;
		feedback_priority: string | null;
		feedback_status: string | null;
		feedback_tags: string[] | null;
		feedback_title: string;
		feedback_type: string | null;
		founder_responded_at: string | null;
		founder_response: string | null;
		id: string;
		implemented_at: string | null;
		member_id: string | null;
		updated_at: string | null;
		upvotes: number | null;
		user_id: string | null;
	};
	beta_members: {
		access_level: string | null;
		beta_tier: string | null;
		company_name: string | null;
		created_at: string | null;
		deactivated_at: string | null;
		deactivation_reason: string | null;
		discount_percentage: number | null;
		early_access_features: string[] | null;
		email: string;
		full_name: string;
		has_lifetime_pricing: boolean | null;
		id: string;
		is_active: boolean | null;
		job_title: string | null;
		joined_at: string | null;
		last_active_at: string | null;
		signup_id: string | null;
		total_calls_attended: number | null;
		total_features_requested: number | null;
		total_feedback_submitted: number | null;
		updated_at: string | null;
		user_id: string | null;
		user_timezone: string | null;
		wants_community_access: boolean | null;
		wants_feature_updates: boolean | null;
		wants_weekly_calls: boolean | null;
	};
	beta_signups: {
		approved_at: string | null;
		biggest_challenge: string | null;
		company_name: string | null;
		created_at: string;
		email: string;
		full_name: string;
		id: string;
		invited_by: string | null;
		ip_address: unknown;
		job_title: string | null;
		productivity_tools: string[] | null;
		referral_source: string | null;
		signup_status: string | null;
		updated_at: string;
		user_agent: string | null;
		user_timezone: string | null;
		wants_community_access: boolean | null;
		wants_weekly_calls: boolean | null;
		why_interested: string | null;
	};
	billing_accounts: {
		billing_state: string;
		billing_tier: string;
		created_at: string;
		cycle_end_at: string | null;
		cycle_start_at: string | null;
		frozen_at: string | null;
		frozen_reason: string | null;
		id: string;
		updated_at: string;
		user_id: string;
	};
	billing_credit_ledger: {
		created_at: string;
		credits_delta: number;
		event_type: string;
		id: string;
		idempotency_key: string | null;
		metadata: NonNullable<Json>;
		source_id: string | null;
		source_type: string;
		user_id: string;
	};
	billing_ops_anomalies: {
		anomaly_key: string;
		baseline_value: number | null;
		created_at: string;
		delta_ratio: number | null;
		delta_value: number | null;
		details: NonNullable<Json>;
		id: string;
		metric_name: string;
		notification_channels: string[];
		notified_at: string | null;
		observed_value: number;
		severity: string;
		snapshot_date: string;
		snapshot_id: string;
		updated_at: string;
		window_days: number;
	};
	billing_ops_snapshots: {
		anomaly_count: number;
		auto_pro_to_power_escalation_rate: number;
		auto_pro_to_power_transition_window_count: number;
		created_at: string;
		current_power_account_count: number;
		current_power_share: number;
		freeze_transitions_window_count: number;
		frozen_account_share: number;
		frozen_active_count: number;
		generated_alerts: NonNullable<Json>;
		id: string;
		manual_unfreeze_rate: number;
		manual_unfreeze_window_count: number;
		paid_account_count: number;
		pro_to_power_transition_window_count: number;
		snapshot_at: string;
		snapshot_date: string;
		source: string;
		total_accounts_count: number;
		updated_at: string;
		window_days: number;
	};
	billing_state_transitions: {
		change_source: string;
		changed_by_user_id: string | null;
		created_at: string;
		from_billing_state: string | null;
		from_billing_tier: string | null;
		from_frozen_reason: string | null;
		id: string;
		to_billing_state: string;
		to_billing_tier: string;
		to_frozen_reason: string | null;
		user_id: string;
	};
	builder_follows: {
		created_at: string;
		follower_user_id: string;
		id: string;
		project_id: string | null;
		target_user_id: string;
	};
	builder_profile_activity_daily: {
		by_agents: number;
		changes: number;
		day: string;
		project_id: string;
		user_id: string;
	};
	builder_profile_links: {
		audience: string;
		created_at: string;
		id: string;
		kind: string;
		label: string | null;
		note: string | null;
		position: number;
		updated_at: string;
		url: string;
		user_id: string;
	};
	builder_profile_projects: {
		audience: string;
		created_at: string;
		goal_ids: string[];
		level: string;
		link_url: string | null;
		looking_for: string | null;
		pitch: string | null;
		position: number;
		project_id: string;
		public_name: string | null;
		reply_url: string | null;
		show_next_milestone: boolean;
		this_week: string | null;
		this_week_at: string | null;
		updated_at: string;
		user_id: string;
	};
	builder_profile_stat_visitors: {
		day: string;
		hits: number;
		kind: string;
		subject: string;
		user_id: string;
		visitor: string;
	};
	builder_profile_stats_daily: {
		asks: number;
		day: string;
		follows: number;
		link_taps: number;
		project_views: number;
		user_id: string;
		views: number;
	};
	builder_profile_updates: {
		body: string;
		created_at: string;
		decided_at: string | null;
		id: string;
		project_id: string | null;
		source: string;
		status: string;
		user_id: string;
		week_of: string;
	};
	builder_profile_writing: {
		created_at: string;
		page_id: string;
		position: number;
		user_id: string;
	};
	builder_profiles: {
		activity_refreshed_at: string | null;
		avatar_url: string | null;
		build_log_includes_private: boolean;
		cover_url: string | null;
		created_at: string;
		headline: string | null;
		links_rev: number;
		location: string | null;
		now_text: string | null;
		now_updated_at: string | null;
		projects_rev: number;
		published_at: string | null;
		show_agent_split: boolean;
		show_build_log: boolean;
		show_builds_with: boolean;
		show_on_collaborator_pages: boolean;
		show_writing: boolean;
		status: string;
		updated_at: string;
		user_id: string;
		weekly_drafts: boolean;
	};
	calendar_access_audit_events: {
		calendar_source_id: string | null;
		connection_id: string | null;
		created_at: string;
		id: string;
		metadata: NonNullable<Json>;
		operation: string;
		outcome: string;
		reason_code: string | null;
		user_id: string;
	};
	calendar_analyses: {
		ai_model: string | null;
		ai_model_version: string | null;
		analysis_warnings: NonNullable<Json>;
		calendar_source_ids: string[];
		calendars_analyzed: string[] | null;
		completed_at: string | null;
		confidence_average: number | null;
		created_at: string | null;
		date_range_end: string | null;
		date_range_start: string | null;
		error_message: string | null;
		events_analyzed: number | null;
		events_excluded: number | null;
		id: string;
		partial_result: boolean;
		processing_time_ms: number | null;
		projects_created: number | null;
		projects_suggested: number | null;
		source_statuses: NonNullable<Json>;
		started_at: string | null;
		status: string | null;
		tasks_created: number | null;
		total_tokens_used: number | null;
		updated_at: string | null;
		user_feedback: string | null;
		user_id: string;
		user_rating: number | null;
	};
	calendar_analysis_events: {
		analysis_id: string;
		attendee_count: number | null;
		calendar_event_id: string;
		calendar_id: string;
		calendar_source_id: string | null;
		contributing_source_event_ids: NonNullable<Json>;
		created_at: string | null;
		event_end: string | null;
		event_start: string | null;
		event_title: string | null;
		exclusion_reason: string | null;
		id: string;
		included_in_analysis: boolean | null;
		is_organizer: boolean | null;
		is_recurring: boolean | null;
		recurrence_pattern: string | null;
		suggestion_id: string;
	};
	calendar_analysis_preferences: {
		analysis_frequency: string | null;
		auto_accept_confidence: number | null;
		auto_analyze_on_connect: boolean | null;
		create_tasks_from_events: boolean | null;
		created_at: string | null;
		exclude_all_day_events: boolean | null;
		exclude_declined_events: boolean | null;
		exclude_personal_events: boolean | null;
		exclude_tentative_events: boolean | null;
		excluded_calendar_ids: string[] | null;
		id: string;
		included_calendar_ids: string[] | null;
		last_auto_analysis_at: string | null;
		minimum_attendees: number | null;
		minimum_confidence_to_show: number | null;
		updated_at: string | null;
		user_id: string;
	};
	calendar_connection_credentials: {
		access_token_ciphertext: string;
		access_token_expires_at: string | null;
		connection_id: string;
		created_at: string;
		granted_scopes: string[];
		id: string;
		key_version: number;
		last_refreshed_at: string | null;
		oauth_client_kind: string;
		refresh_token_ciphertext: string;
		refresh_token_expires_at: string | null;
		revoked_at: string | null;
		token_type: string;
		updated_at: string;
	};
	calendar_event_orphan_receipts: {
		attempt_count: number;
		calendar_source_id: string;
		created_at: string;
		entity_id: string;
		entity_kind: string;
		id: string;
		last_attempted_at: string | null;
		operation: string;
		provider_event_id: string;
		reason_code: string;
		resolved_at: string | null;
		status: string;
		updated_at: string;
		user_id: string;
	};
	calendar_ingest_changes: {
		after: NonNullable<Json>;
		applied_at: string;
		applied_event_updated_at: string | null;
		before: NonNullable<Json>;
		calendar_source_id: string | null;
		change_kind: string;
		created_at: string;
		external_event_id: string;
		fields: string[];
		id: string;
		onto_event_id: string | null;
		origin: string;
		project_id: string | null;
		provider_calendar_id: string;
		status: string;
		task_id: string | null;
		title: string;
		undone_at: string | null;
		user_id: string;
	};
	calendar_oauth_states: {
		code_verifier: string;
		connection_id: string | null;
		consumed_at: string | null;
		created_at: string;
		expires_at: string;
		id: string;
		nonce: string;
		oauth_client_kind: string;
		redirect_path: string;
		state_hash: string;
		user_id: string;
	};
	calendar_project_suggestions: {
		ai_reasoning: string | null;
		analysis_id: string;
		calendar_event_ids: string[];
		calendar_ids: string[] | null;
		calendar_source_event_ids: NonNullable<Json>;
		confidence_score: number;
		created_at: string | null;
		created_project_id: string | null;
		detected_keywords: string[] | null;
		event_count: number | null;
		event_patterns: Json | null;
		id: string;
		rejection_reason: string | null;
		status: string | null;
		status_changed_at: string | null;
		suggested_context: string | null;
		suggested_description: string | null;
		suggested_name: string;
		suggested_priority: string | null;
		suggested_tasks: Json | null;
		tasks_created_count: number | null;
		updated_at: string | null;
		user_id: string;
		user_modified_context: string | null;
		user_modified_description: string | null;
		user_modified_name: string | null;
	};
	calendar_webhook_channels: {
		calendar_id: string | null;
		calendar_source_id: string | null;
		channel_id: string;
		created_at: string;
		expiration: number;
		id: string;
		resource_id: string | null;
		sync_token: string | null;
		updated_at: string;
		user_id: string;
		webhook_token: string;
	};
	chat_capture_checkpoints: {
		applied_sections: string[];
		created_at: string;
		details: NonNullable<Json>;
		id: string;
		project_id: string | null;
		review_run_id: string | null;
		review_sections: string[];
		session_id: string;
		start_here_after_updated_at: string | null;
		start_here_before: string | null;
		start_here_document_id: string | null;
		status: string;
		thinking_log_document_id: string | null;
		thinking_log_entry: string | null;
		through_message_at: string | null;
		through_message_id: string | null;
		trigger: string;
		undone_at: string | null;
		user_id: string;
		user_message_count: number;
	};
	chat_compressions: {
		compressed_message_count: number;
		compressed_tokens: number;
		compression_ratio: number | null;
		created_at: string | null;
		first_message_id: string | null;
		id: string;
		key_points: Json | null;
		last_message_id: string | null;
		original_message_count: number;
		original_tokens: number;
		session_id: string;
		summary: string;
		tool_usage_summary: Json | null;
	};
	chat_context_cache: {
		abbreviated_context: NonNullable<Json>;
		abbreviated_tokens: number;
		access_count: number | null;
		accessed_at: string | null;
		cache_key: string | null;
		context_type: string;
		created_at: string | null;
		entity_id: string | null;
		expires_at: string;
		full_context_available: boolean | null;
		full_tokens_estimate: number | null;
		id: string;
		metadata: Json | null;
		related_entity_ids: string[] | null;
		user_id: string;
	};
	chat_message_attachments: {
		asset_id: string | null;
		attachment_kind: string;
		created_at: string;
		display_order: number;
		id: string;
		media_type: string;
		message_id: string;
		metadata: NonNullable<Json>;
		project_id: string | null;
		role: string;
		session_id: string;
		user_id: string;
	};
	chat_messages: {
		completion_tokens: number | null;
		content: string;
		created_at: string | null;
		error_code: string | null;
		error_message: string | null;
		id: string;
		message_type: string | null;
		metadata: Json | null;
		operation_ids: string[] | null;
		prompt_tokens: number | null;
		role: string;
		session_id: string;
		tool_call_id: string | null;
		tool_calls: Json | null;
		tool_name: string | null;
		tool_result: Json | null;
		total_tokens: number | null;
		user_id: string;
	};
	chat_operations: {
		after_data: Json | null;
		batch_id: string | null;
		before_data: Json | null;
		chat_session_id: string;
		conditions: Json | null;
		created_at: string | null;
		data: NonNullable<Json>;
		duration_ms: number | null;
		enabled: boolean | null;
		entity_id: string | null;
		error_message: string | null;
		executed_at: string | null;
		id: string;
		operation_type: string;
		reasoning: string | null;
		ref: string | null;
		result: Json | null;
		search_query: string | null;
		sequence_number: number | null;
		status: string | null;
		table_name: string;
		user_id: string;
	};
	chat_prompt_eval_assertions: {
		actual: Json | null;
		assertion_key: string;
		created_at: string;
		details: string | null;
		eval_run_id: string;
		expected: Json | null;
		id: string;
		status: string;
	};
	chat_prompt_eval_runs: {
		completed_at: string | null;
		created_at: string;
		created_by: string | null;
		id: string;
		runner_type: string;
		scenario_slug: string;
		scenario_version: string;
		started_at: string;
		status: string;
		summary: NonNullable<Json>;
		turn_run_id: string;
	};
	chat_prompt_snapshots: {
		approx_prompt_tokens: number | null;
		context_payload: Json | null;
		created_at: string;
		id: string;
		message_chars: number;
		messages_sha256: string;
		model_messages: NonNullable<Json>;
		prompt_sections: Json | null;
		prompt_variant: string;
		rendered_dump_text: string | null;
		request_payload: Json | null;
		session_id: string;
		snapshot_version: string;
		system_prompt: string;
		system_prompt_chars: number;
		system_prompt_sha256: string;
		tool_definitions: Json | null;
		tools_sha256: string | null;
		turn_run_id: string;
		user_id: string;
	};
	chat_saved_texts: {
		asset_id: string | null;
		char_count: number;
		contains: string | null;
		content_sha256: string;
		created_at: string;
		file_names: string[];
		id: string;
		label: string | null;
		label_kind: string | null;
		label_status: string;
		labelled_at: string | null;
		message_id: string;
		ordinal: number;
		parts: NonNullable<Json>;
		saved_document_id: string | null;
		session_id: string;
		source_kind: string;
		user_id: string;
	};
	chat_session_shares: {
		author_name: string;
		created_at: string;
		id: string;
		included_message_ids: string[];
		last_viewed_at: string | null;
		policy_version: string;
		review: Json | null;
		revoked_at: string | null;
		session_id: string;
		show_author: boolean;
		snapshot: NonNullable<Json>;
		title: string;
		token: string;
		updated_at: string;
		user_id: string;
		view_count: number;
	};
	chat_sessions: {
		agent_metadata: Json | null;
		archived_at: string | null;
		auto_accept_operations: boolean | null;
		auto_title: string | null;
		capture_watermark_at: string | null;
		capture_watermark_message_id: string | null;
		chat_topics: string[] | null;
		chat_type: string | null;
		compressed_at: string | null;
		context_type: string;
		created_at: string | null;
		entity_id: string | null;
		extracted_entities: Json | null;
		id: string;
		last_classified_at: string | null;
		last_message_at: string | null;
		message_count: number | null;
		preferences: Json | null;
		status: string;
		summary: string | null;
		title: string | null;
		tool_call_count: number | null;
		total_tokens_used: number | null;
		updated_at: string | null;
		user_id: string;
	};
	chat_sessions_projects: {
		chat_session_id: string;
		id: string;
		linked_at: string | null;
		project_id: string;
	};
	chat_tool_executions: {
		affected_entities: NonNullable<Json>;
		arguments: NonNullable<Json>;
		client_turn_id: string | null;
		created_at: string | null;
		effect_id: string | null;
		error_message: string | null;
		execution_time_ms: number | null;
		gateway_op: string | null;
		help_path: string | null;
		id: string;
		message_id: string | null;
		provider_tool_call_id: string | null;
		requires_user_action: boolean | null;
		result: Json | null;
		result_count: number | null;
		sequence_index: number | null;
		session_id: string;
		stream_run_id: string | null;
		success: boolean;
		tokens_consumed: number | null;
		tool_category: string | null;
		tool_name: string;
		turn_run_id: string | null;
		zero_result: boolean | null;
	};
	chat_turn_checkpoints: {
		checkpoint_type: string;
		created_at: string;
		digest: NonNullable<Json>;
		execution_generation: number | null;
		expires_at: string | null;
		id: string;
		question: string | null;
		reason: string;
		resume_context: NonNullable<Json>;
		resume_started_at: string | null;
		resume_turn_run_id: string | null;
		resumed_at: string | null;
		session_id: string;
		status: string;
		supervisor_decision: NonNullable<Json>;
		supervisor_sequence: number | null;
		supervisor_transition_id: string | null;
		turn_run_id: string;
		updated_at: string;
		user_id: string;
	};
	chat_turn_document_read_batches: {
		created_at: string;
		document_ids: NonNullable<Json>;
		execution_generation: number;
		request_hash: string;
		result: NonNullable<Json>;
		result_hash: string;
		step_attempt_id: string;
		turn_run_id: string;
	};
	chat_turn_effects: {
		canonical_argument_hash: string;
		created_at: string;
		downstream_idempotency_supported: boolean;
		downstream_receipt: Json | null;
		execution_generation: number;
		failure_code: string | null;
		finished_at: string | null;
		id: string;
		operation_name: string;
		provider_tool_call_id: string | null;
		reserved_at: string;
		session_id: string;
		started_at: string | null;
		state: string;
		tool_name: string;
		turn_run_id: string;
		uncertain_reconciled_at: string | null;
		updated_at: string;
		user_id: string;
	};
	chat_turn_events: {
		created_at: string;
		event_id: string;
		event_type: string;
		execution_generation: number;
		id: string;
		payload: NonNullable<Json>;
		phase: string;
		sequence_index: number;
		session_id: string;
		stream_run_id: string;
		turn_run_id: string;
		user_id: string;
		worker_transition_id: string | null;
	};
	chat_turn_input_artifacts: {
		artifact_version: string;
		content_bytes: number;
		content_hash: string;
		created_at: string;
		history: NonNullable<Json>;
		history_bytes: number;
		history_hash: string | null;
		history_source: string;
		id: string;
		prepared: Json | null;
		request: Json | null;
		request_hash: string | null;
		retain_until: string;
		session_id: string;
		source_prepared_prompt_id: string | null;
		turn_run_id: string;
		user_id: string;
	};
	chat_turn_recovery_failures: {
		failure_count: number;
		first_failed_at: string;
		last_error: string | null;
		last_failed_at: string;
		last_sqlstate: string | null;
		turn_run_id: string;
	};
	chat_turn_runs: {
		assistant_message_id: string | null;
		cache_age_seconds: number | null;
		cache_source: string | null;
		cancel_reason: string | null;
		cancel_requested_at: string | null;
		client_turn_id: string | null;
		context_type: string;
		correlation_id: string;
		created_at: string;
		entity_id: string | null;
		execution_generation: number;
		execution_mode: string;
		execution_started_at: string | null;
		failure_code: string | null;
		finished_at: string | null;
		finished_reason: string | null;
		first_canonical_op: string | null;
		first_help_path: string | null;
		first_lane: string | null;
		first_skill_path: string | null;
		first_visible_text_at: string | null;
		first_visible_text_source: string | null;
		gateway_enabled: boolean;
		history_compressed: boolean | null;
		history_cutoff_at: string | null;
		history_for_model_count: number | null;
		history_message_ids: string[] | null;
		history_strategy: string | null;
		id: string;
		input_artifact_id: string | null;
		irreversible_boundary_at: string | null;
		last_event_sequence: number;
		last_progress_at: string | null;
		llm_pass_count: number;
		mutation_reserved_at: string | null;
		prepared_prompt_hit: boolean | null;
		prepared_prompt_id: string | null;
		prepared_prompt_miss_reason: string | null;
		prepared_surface_profile: string | null;
		project_id: string | null;
		prompt_snapshot_id: string | null;
		queue_job_id: string | null;
		raw_history_count: number | null;
		request_hash: string | null;
		request_hash_version: string | null;
		request_message: string;
		request_payload: NonNullable<Json>;
		request_payload_version: string;
		request_prewarmed_context: boolean | null;
		session_id: string;
		source: string;
		stale_context_policy: string | null;
		started_at: string;
		status: string;
		stream_run_id: string;
		terminal_event_id: string | null;
		terminalized_at: string | null;
		timing_metric_id: string | null;
		tool_call_count: number;
		tool_round_count: number;
		transport_contract_version: string | null;
		transport_decision_id: string | null;
		updated_at: string;
		user_id: string;
		user_message_id: string | null;
		validation_failure_count: number;
		worker_lease_generation: number | null;
		worker_lease_renewed_at: string | null;
		worker_started_at: string | null;
	};
	chat_turn_signals: {
		consumed_at: string | null;
		consumed_by_generation: number | null;
		created_at: string;
		id: string;
		kind: string;
		reason: string;
		session_id: string;
		signal_version: string;
		source: string;
		turn_run_id: string;
		user_id: string;
	};
	chat_turn_specialist_selection_shadows: {
		attempt_token: string;
		completed_at: string | null;
		context_hash: string;
		context_id: string;
		created_at: string;
		execution_generation: number;
		input: NonNullable<Json>;
		input_hash: string;
		request_hash: string;
		result: Json | null;
		result_hash: string | null;
		turn_run_id: string;
	};
	chat_turn_specialist_snapshots: {
		created_at: string;
		project_id: string;
		request_hash: string;
		session_id: string;
		snapshot: NonNullable<Json>;
		snapshot_hash: string;
		turn_run_id: string;
		user_id: string;
	};
	chat_turn_stream_state: {
		assistant_text: string;
		created_at: string;
		durable_through_sequence: number;
		execution_generation: number;
		first_text_persisted_at: string | null;
		last_text_batch_id: string | null;
		last_text_end_bytes: number | null;
		last_text_sequence: number | null;
		projection: NonNullable<Json>;
		projection_durable_sequence: number;
		reconcile_required: boolean;
		session_id: string;
		snapshot_sequence: number;
		turn_run_id: string;
		updated_at: string;
		user_id: string;
	};
	chat_turn_workflow_dispatches: {
		actual_micro_usd: number | null;
		created_at: string;
		dispatch_id: string;
		dispatch_kind: string;
		dispatched_at: string | null;
		estimated_input_tokens: number;
		max_output_tokens: number;
		model_requested: string;
		physical_attempt: number;
		pricing: NonNullable<Json>;
		provider_request_id: string | null;
		provider_usage: Json | null;
		reconciled_at: string | null;
		reconciliation_id: string | null;
		reconciliation_receipt: Json | null;
		reserved_at: string;
		reserved_generation: number;
		reserved_micro_usd: number;
		serialized_request_bytes: number;
		session_id: string;
		settled_at: string | null;
		settlement_token: string;
		state: string;
		step_attempt_id: string;
		step_key: string;
		turn_run_id: string;
		uncertain_at: string | null;
		updated_at: string;
		user_id: string;
	};
	chat_turn_workflow_runs: {
		answer_editor_step_attempt_id: string | null;
		answer_id: string | null;
		answer_last_batch_id: string | null;
		answer_text: string;
		answer_text_sha256: string | null;
		context_accepted_at: string | null;
		context_accepted_generation: number | null;
		context_bytes: number | null;
		context_hash: string | null;
		context_id: string | null;
		context_identity: Json | null;
		context_payload: Json | null;
		created_at: string;
		deadline_at: string | null;
		evidence_versions: Json | null;
		finished_at: string | null;
		first_execution_started_at: string | null;
		max_physical_dispatches: number;
		max_spend_micro_usd: number;
		max_step_attempts: number;
		phase: string;
		plan: Json | null;
		plan_hash: string | null;
		plan_installed_at: string | null;
		plan_installed_generation: number | null;
		plan_version: string | null;
		policy: NonNullable<Json>;
		policy_ref: string;
		preparation_version: string | null;
		project_id: string;
		recovery_count: number;
		request_artifact_id: string;
		request_hash: string;
		session_id: string;
		synthesis_accepted_at: string | null;
		synthesis_headroom_micro_usd: number;
		synthesis_quality: string | null;
		synthesis_status: string;
		terminal_outcome: string | null;
		turn_run_id: string;
		updated_at: string;
		user_id: string;
		whole_run_lifetime_ms: number;
		workflow_version: string;
	};
	chat_turn_workflow_steps: {
		accepted_at: string | null;
		accepted_attempt_id: string | null;
		assignment: NonNullable<Json>;
		attempt_ids: string[];
		attempts_used: number;
		capability: string;
		claimed_at: string | null;
		created_at: string;
		current_attempt_generation: number | null;
		current_attempt_id: string | null;
		depends_on: string[];
		failure_code: string | null;
		finished_at: string | null;
		input_evidence: Json | null;
		plan_version: string;
		quality: string | null;
		result: Json | null;
		result_bytes: number | null;
		result_hash: string | null;
		session_id: string;
		status: string;
		step_key: string;
		turn_run_id: string;
		updated_at: string;
		user_id: string;
	};
	company_directory: {
		country: string | null;
		founded: number | null;
		industry: string | null;
		linkedin_url: string | null;
		locality: string | null;
		name: string;
		name_key: string;
		region: string | null;
		size: string | null;
		size_rank: number;
		website: string | null;
	};
	company_directory_loads: {
		countries: string[];
		id: number;
		loaded_at: string;
		release: string;
		row_count: number;
	};
	company_lookup_cache: {
		candidates: NonNullable<Json>;
		fetched_at: string;
		name_key: string;
		source: string;
	};
	consolidation_merges: {
		cluster_key: string;
		cost_usd: number;
		coverage: Json | null;
		created_at: string;
		created_document_id: string | null;
		error: string | null;
		id: string;
		ledger: Json | null;
		markdown: string | null;
		run_id: string;
		source_ids: string[];
		status: string;
		target_project_id: string;
		title: string;
		updated_at: string;
	};
	consolidation_questions: {
		answer: Json | null;
		answered_at: string | null;
		created_at: string;
		draft: Json | null;
		evidence: NonNullable<Json>;
		header: string;
		id: string;
		options: NonNullable<Json>;
		piece: string;
		priority: number;
		question: string;
		recommended_option_id: string | null;
		run_id: string;
		skip_option_id: string;
		status: string;
		updated_at: string;
	};
	consolidation_runs: {
		cost_usd: number;
		created_at: string;
		error: string | null;
		finished_at: string | null;
		id: string;
		mode: string;
		plan: Json | null;
		progress: NonNullable<Json>;
		project_ids: string[];
		receipt: Json | null;
		request: string | null;
		root_project_id: string;
		status: string;
		updated_at: string;
		user_id: string;
	};
	cron_logs: {
		created_at: string | null;
		error_message: string | null;
		executed_at: string;
		id: string;
		job_name: string;
		message: string | null;
		status: string;
	};
	customer_subscriptions: {
		cancel_at: string | null;
		canceled_at: string | null;
		cancellation_reason: string | null;
		created_at: string | null;
		current_period_end: string | null;
		current_period_start: string | null;
		id: string;
		metadata: Json | null;
		plan_id: string | null;
		status: string;
		stripe_customer_id: string;
		stripe_price_id: string | null;
		stripe_subscription_id: string;
		trial_end: string | null;
		trial_start: string | null;
		updated_at: string | null;
		user_id: string;
	};
	cycle_runs: {
		attempt_count: number;
		created_at: string;
		cycle_id: string;
		cycle_version: number;
		definition_snapshot: NonNullable<Json>;
		delivery_intent: NonNullable<Json>;
		error_code: string | null;
		error_message: string | null;
		execution_input: NonNullable<Json>;
		finished_at: string | null;
		id: string;
		idempotency_key: string;
		kind: string;
		occurrence_key: string;
		outcome: Json | null;
		processing_token: string | null;
		project_id: string | null;
		queue_job_id: string | null;
		queue_job_record_id: string | null;
		queued_at: string | null;
		result: Json | null;
		scheduled_for: string | null;
		started_at: string | null;
		status: string;
		trigger: string;
		trigger_id: string | null;
		trigger_snapshot: Json | null;
		triggered_at: string;
		updated_at: string;
		user_id: string;
	};
	cycle_triggers: {
		created_at: string;
		cycle_id: string;
		deleted_at: string | null;
		id: string;
		last_fired_at: string | null;
		next_run_at: string | null;
		scheduler_claim_expires_at: string | null;
		scheduler_claim_token: string | null;
		spec: NonNullable<Json>;
		state: string;
		trigger_type: string;
		updated_at: string;
		version: number;
	};
	cycles: {
		attention_policy: string;
		config: NonNullable<Json>;
		create_request_fingerprint: string;
		create_request_id: string;
		created_at: string;
		deleted_at: string | null;
		id: string;
		kind: string;
		label: string;
		last_error: string | null;
		last_run_at: string | null;
		last_run_id: string | null;
		next_run_at: string | null;
		policy: NonNullable<Json>;
		project_id: string | null;
		state: string;
		target_type: string;
		updated_at: string;
		user_id: string;
		version: number;
	};
	daily_briefs: {
		brief_date: string;
		created_at: string;
		generation_completed_at: string | null;
		generation_error: string | null;
		generation_progress: Json | null;
		generation_started_at: string | null;
		generation_status: string;
		id: string;
		insights: string | null;
		llm_analysis: string | null;
		metadata: Json | null;
		priority_actions: string[] | null;
		project_brief_ids: string[] | null;
		summary_content: string;
		updated_at: string;
		user_id: string;
	};
	discount_codes: {
		code: string;
		created_at: string | null;
		description: string | null;
		discount_type: string;
		discount_value: number;
		duration: string;
		duration_in_months: number | null;
		id: string;
		is_active: boolean | null;
		max_redemptions: number | null;
		metadata: Json | null;
		stripe_coupon_id: string | null;
		times_redeemed: number | null;
		updated_at: string | null;
		valid_from: string | null;
		valid_until: string | null;
	};
	domain_research_queue: {
		budget: NonNullable<Json>;
		claimed_at: string | null;
		claimed_by: string | null;
		completed_at: string | null;
		created_at: string;
		domain_ids: string[];
		evidence: NonNullable<Json>;
		first_seen_at: string;
		id: string;
		kind: string;
		last_seen_at: string;
		missing_resource_id: string | null;
		missing_skill_id: string | null;
		occurrences: number;
		parent_skill_id: string | null;
		priority: string;
		queue_key: string;
		result: Json | null;
		source_session_ids: string[];
		source_user_count: number;
		status: string;
		summary: string;
		updated_at: string;
		user_need: string;
		work_capability_id: string | null;
	};
	draft_tasks: {
		completed_at: string | null;
		created_at: string | null;
		deleted_at: string | null;
		dependencies: string[] | null;
		description: string | null;
		details: string | null;
		draft_project_id: string;
		duration_minutes: number | null;
		finalized_task_id: string | null;
		id: string;
		outdated: boolean | null;
		parent_task_id: string | null;
		priority: string | null;
		recurrence_end_source: string | null;
		recurrence_ends: string | null;
		recurrence_pattern: string | null;
		source: string | null;
		source_calendar_event_id: string | null;
		source_calendar_source_id: string | null;
		start_date: string | null;
		status: string | null;
		task_steps: Json | null;
		task_type: string | null;
		title: string;
		updated_at: string | null;
		user_id: string;
	};
	email_access_audit_events: {
		connection_id: string | null;
		created_at: string;
		id: string;
		metadata: NonNullable<Json>;
		operation: string;
		outcome: string;
		reason_code: string | null;
		user_id: string;
	};
	email_attachments: {
		cid: string | null;
		content_type: string;
		created_at: string | null;
		created_by: string;
		email_id: string | null;
		file_size: number;
		filename: string;
		id: string;
		image_height: number | null;
		image_width: number | null;
		is_image: boolean | null;
		is_inline: boolean | null;
		optimized_versions: Json | null;
		original_filename: string;
		storage_bucket: string;
		storage_path: string;
	};
	email_campaign_recipients: {
		attempt_count: number;
		beta_signup_id: string | null;
		body_override: string | null;
		bounced_at: string | null;
		campaign_id: string;
		context: NonNullable<Json>;
		created_at: string;
		email: string;
		email_id: string | null;
		error_message: string | null;
		first_name: string | null;
		id: string;
		included: boolean;
		lease_expires_at: string | null;
		message_id: string | null;
		name: string | null;
		override_source: string | null;
		replied_at: string | null;
		reply_checked_at: string | null;
		scheduled_for: string | null;
		segment: string;
		sent_at: string | null;
		skip_reason: string | null;
		source_email_id: string | null;
		status: string;
		subject_override: string | null;
		tailor_error: string | null;
		tailor_status: string;
		tailored_at: string | null;
		tracking_id: string | null;
		updated_at: string;
		user_id: string | null;
	};
	email_campaigns: {
		audience: NonNullable<Json>;
		body_template: string;
		canceled_at: string | null;
		completed_at: string | null;
		created_at: string;
		created_by: string | null;
		from_name: string;
		id: string;
		metadata: NonNullable<Json>;
		name: string;
		queued_at: string | null;
		source: string;
		starts_at: string | null;
		status: string;
		subject_template: string;
		tailoring_instructions: string | null;
		updated_at: string;
		wave_interval_minutes: number;
		wave_size: number;
	};
	email_capability_grants: {
		capability: string;
		connection_id: string;
		consent_policy_version: string;
		created_at: string;
		disabled_at: string | null;
		enabled_at: string | null;
		enabled_by_user_id: string | null;
		granted_scopes: string[];
		id: string;
		status: string;
		updated_at: string;
	};
	email_connection_credentials: {
		access_token_ciphertext: string;
		access_token_expires_at: string | null;
		connection_id: string;
		created_at: string;
		grant_kind: string;
		granted_scopes: string[];
		id: string;
		key_version: number;
		last_refreshed_at: string | null;
		oauth_client_kind: string;
		refresh_token_ciphertext: string;
		refresh_token_expires_at: string | null;
		revoked_at: string | null;
		token_type: string;
		updated_at: string;
	};
	email_logs: {
		bcc: string[] | null;
		body: string;
		cc: string[] | null;
		created_at: string;
		error_message: string | null;
		id: string;
		metadata: Json | null;
		reply_to: string | null;
		sent_at: string | null;
		status: string;
		subject: string;
		to_email: string;
		user_id: string | null;
	};
	email_oauth_states: {
		code_verifier: string;
		connection_id: string | null;
		consumed_at: string | null;
		created_at: string;
		expires_at: string;
		id: string;
		nonce: string;
		oauth_client_kind: string;
		redirect_path: string;
		state_hash: string;
		user_id: string;
	};
	email_project_profile_versions: {
		compiler_version: string;
		created_at: string;
		diff: NonNullable<Json>;
		groups: NonNullable<Json>;
		id: string;
		omitted: NonNullable<Json>;
		profile_hash: string;
		profile_id: string;
		profile_version: number;
		source_snapshot_at: string;
	};
	email_project_profiles: {
		compiler_version: string | null;
		created_at: string;
		current_profile_hash: string | null;
		current_version: number;
		deleted_at: string | null;
		id: string;
		project_id: string;
		source_snapshot_at: string | null;
		updated_at: string;
		user_id: string;
	};
	email_project_rules: {
		connection_id: string | null;
		created_at: string;
		disabled_at: string | null;
		id: string;
		key_version: number;
		match_value_ciphertext: string;
		match_value_hash: string;
		project_id: string;
		rule_kind: string;
		source_decision_id: string | null;
		updated_at: string;
		user_id: string;
	};
	email_project_update_runs: {
		accounts_read: number;
		created_at: string;
		emails_read: number;
		error: string | null;
		finished_at: string | null;
		id: string;
		status: string;
		suggestions_created: number;
		user_id: string;
		window_end: string;
		window_start: string;
	};
	email_project_updates: {
		action: string;
		connection_id: string | null;
		created_at: string;
		decided_at: string | null;
		email: NonNullable<Json>;
		error: string | null;
		id: string;
		message_id: string;
		project_id: string;
		proposal: NonNullable<Json>;
		run_id: string | null;
		status: string;
		task_id: string | null;
		title: string;
		updated_at: string;
		user_id: string;
		why: string | null;
	};
	email_recipients: {
		created_at: string | null;
		delivered_at: string | null;
		email_id: string;
		error_message: string | null;
		id: string;
		last_opened_at: string | null;
		open_count: number | null;
		opened_at: string | null;
		recipient_email: string;
		recipient_id: string | null;
		recipient_name: string | null;
		recipient_type: string;
		sent_at: string | null;
		status: string;
		updated_at: string | null;
	};
	email_relevance_adjudications: {
		corrected_project_id: string | null;
		correction_reason: string | null;
		created_at: string;
		decision: string;
		decision_hash: string;
		id: string;
		idempotency_key_hash: string;
		review_contract_version: string;
		reviewer_user_id: string;
		rule_proposal: string | null;
		run_id: string;
		sample_id: string;
		user_id: string;
		variant_blinded: boolean;
	};
	email_relevance_message_observations: {
		connection_scope_id: string;
		created_at: string;
		discovery_page: number;
		evidence_fingerprints: string[];
		id: string;
		internal_date: string | null;
		key_version: number;
		mailbox_inbox: boolean | null;
		mailbox_sent: boolean | null;
		processed_at: string | null;
		processing_state: string;
		provider_message_id_ciphertext: string;
		provider_message_id_hash: string;
		provider_thread_id_ciphertext: string;
		provider_thread_id_hash: string;
		retention_expires_at: string;
		run_id: string;
		user_id: string;
	};
	email_relevance_project_candidates: {
		actor_overlap: boolean;
		actor_overlap_count: number;
		artifact_overlap: boolean;
		artifact_overlap_count: number;
		candidate_state: string;
		confidence: number;
		confirmed_thread: boolean;
		created_at: string;
		domain_overlap: boolean;
		domain_overlap_count: number;
		explicit_rule: boolean;
		id: string;
		identifier_overlap: boolean;
		identifier_overlap_count: number;
		lexical_overlap: boolean;
		lexical_overlap_count: number;
		negative_evidence: boolean;
		negative_evidence_count: number;
		observation_id: string;
		policy_version: string;
		profile_version_id: string;
		project_id: string;
		retention_expires_at: string;
		score: number;
		scorer_version: string;
		user_id: string;
		variant: string;
	};
	email_relevance_review_samples: {
		a_actor_overlap: boolean;
		a_artifact_overlap: boolean;
		a_confidence: number | null;
		a_confirmed_thread: boolean;
		a_domain_overlap: boolean;
		a_explicit_rule: boolean;
		a_identifier_overlap: boolean;
		a_lexical_overlap: boolean;
		a_negative_evidence: boolean;
		a_score: number | null;
		b_actor_overlap: boolean;
		b_artifact_overlap: boolean;
		b_confidence: number | null;
		b_confirmed_thread: boolean;
		b_domain_overlap: boolean;
		b_explicit_rule: boolean;
		b_identifier_overlap: boolean;
		b_lexical_overlap: boolean;
		b_negative_evidence: boolean;
		b_score: number | null;
		candidate_a_id: string | null;
		candidate_b_id: string | null;
		connection_scope_id: string;
		created_at: string;
		id: string;
		profile_version_id: string;
		project_id: string;
		reviewed_at: string | null;
		run_id: string;
		sample_key_hash: string;
		sample_order: number;
		sampling_stratum: string;
		sampling_version: string;
		sampling_weight: number;
		source_observation_id: string;
		source_retention_expires_at: string;
		state: string;
		stratum_population_size: number;
		stratum_sample_size: number;
		user_id: string;
	};
	email_relevance_scan_connections: {
		checkpoint_attempts: number;
		checkpoint_version: number;
		completed_at: string | null;
		connection_id: string | null;
		created_at: string;
		cursor_envelope: string | null;
		cursor_key_version: number | null;
		gmail_quota_budget: number;
		gmail_quota_reserved: number;
		gmail_quota_used: number;
		id: string;
		last_error_code: string | null;
		lease_expires_at: string | null;
		lease_owner: string | null;
		lease_token_hash: string | null;
		list_pages_completed: number;
		max_attempts: number;
		message_cap: number;
		messages_seen: number;
		metadata_batch_ceiling: number;
		model_cost_budget_micros: number;
		model_token_budget: number;
		next_attempt_at: string | null;
		observations_discovered: number;
		observations_processed: number;
		pending_cursor_envelope: string | null;
		pending_cursor_key_version: number | null;
		pending_page_is_final: boolean | null;
		raw_content_byte_budget: number;
		run_id: string;
		runtime_ms_budget: number;
		runtime_ms_reserved: number;
		runtime_ms_used: number;
		started_at: string | null;
		state: string;
		steps_completed: number;
		synthetic_step: number;
		terminal_reason_code: string | null;
		total_attempts: number;
		updated_at: string;
	};
	email_relevance_scan_projects: {
		created_at: string;
		invalidated_at: string | null;
		invalidation_reason_code: string | null;
		profile_hash: string;
		profile_id: string;
		profile_version: number;
		project_id: string;
		run_id: string;
	};
	email_relevance_scan_reservations: {
		attempt: number;
		checkpoint_version: number;
		connection_scope_id: string;
		created_at: string;
		id: string;
		operation_code: string;
		operation_id: string;
		policy_version: string;
		reserved_quantity: number;
		resource_kind: string;
		run_id: string;
		settled_at: string | null;
		settled_quantity: number | null;
		state: string;
	};
	email_relevance_scan_runs: {
		cancel_requested_at: string | null;
		completed_at: string | null;
		configuration: NonNullable<Json>;
		connection_count: number;
		control_plane_version: string;
		created_at: string;
		expires_at: string;
		gmail_quota_budget: number;
		gmail_quota_reserved: number;
		gmail_quota_used: number;
		id: string;
		idempotency_key_hash: string;
		manifest_hash: string;
		message_cap_per_connection: number;
		messages_seen: number;
		model_cost_budget_micros: number;
		model_token_budget: number;
		pause_requested_at: string | null;
		project_count: number;
		query_policy_version: string;
		quota_policy_version: string;
		raw_content_byte_budget: number;
		runtime_ms_budget: number;
		runtime_ms_reserved: number;
		runtime_ms_used: number;
		serializer_version: string;
		started_at: string | null;
		state: string;
		steps_completed: number;
		terminal_reason_code: string | null;
		updated_at: string;
		user_id: string;
		window_end: string;
		window_start: string;
	};
	email_scan_checks: {
		checked_at: string;
		connection_id: string;
		expires_at: string;
		message_key: string;
		relevance: number;
		relevant: boolean;
		scope_key: string;
		user_id: string;
	};
	email_sequence_copy_overrides: {
		body: string;
		created_at: string;
		created_by: string | null;
		id: string;
		metadata: NonNullable<Json>;
		sequence_key: string;
		step_key: string;
		subject: string;
		updated_at: string;
		updated_by: string | null;
		variant_key: string;
	};
	email_sequence_enrollments: {
		created_at: string;
		current_step_number: number;
		exit_reason: string | null;
		failure_count: number;
		id: string;
		last_email_id: string | null;
		last_error: string | null;
		last_sent_at: string | null;
		metadata: NonNullable<Json>;
		next_send_at: string | null;
		next_step_number: number | null;
		processing_started_at: string | null;
		recipient_email: string;
		sequence_id: string;
		status: string;
		updated_at: string;
		user_id: string;
	};
	email_sequence_events: {
		branch_key: string | null;
		created_at: string;
		email_id: string | null;
		enrollment_id: string | null;
		event_type: string;
		id: string;
		metadata: NonNullable<Json>;
		reason: string | null;
		sequence_id: string;
		step_key: string | null;
		step_number: number | null;
		user_id: string | null;
	};
	email_sequence_steps: {
		absolute_day_offset: number;
		created_at: string;
		delay_days_after_previous: number;
		id: string;
		metadata: NonNullable<Json>;
		send_on_weekends: boolean;
		send_window_end_hour: number;
		send_window_start_hour: number;
		sequence_id: string;
		status: string;
		step_key: string;
		step_number: number;
		updated_at: string;
	};
	email_sequences: {
		created_at: string;
		description: string | null;
		display_name: string;
		id: string;
		key: string;
		metadata: NonNullable<Json>;
		status: string;
		trigger_type: string;
		updated_at: string;
	};
	email_suppressions: {
		created_at: string;
		email: string;
		id: string;
		metadata: NonNullable<Json>;
		reason: string;
		scope: string;
		source: string;
		updated_at: string;
	};
	email_tracking_events: {
		clicked_url: string | null;
		created_at: string | null;
		email_id: string;
		event_data: Json | null;
		event_type: string;
		id: string;
		ip_address: unknown;
		recipient_id: string | null;
		timestamp: string | null;
		user_agent: string | null;
	};
	emails: {
		category: string | null;
		content: string;
		created_at: string | null;
		created_by: string;
		from_email: string;
		from_name: string;
		id: string;
		scheduled_at: string | null;
		sent_at: string | null;
		status: string;
		subject: string;
		template_data: Json | null;
		tracking_enabled: boolean;
		tracking_id: string | null;
		updated_at: string | null;
	};
	error_logs: {
		app_version: string | null;
		brain_dump_id: string | null;
		browser_info: Json | null;
		completion_tokens: number | null;
		created_at: string;
		endpoint: string | null;
		environment: string | null;
		error_code: string | null;
		error_message: string;
		error_stack: string | null;
		error_type: string;
		http_method: string | null;
		id: string;
		ip_address: unknown;
		llm_max_tokens: number | null;
		llm_model: string | null;
		llm_provider: string | null;
		llm_temperature: number | null;
		metadata: Json | null;
		operation_payload: Json | null;
		operation_type: string | null;
		project_id: string | null;
		prompt_tokens: number | null;
		record_id: string | null;
		request_id: string | null;
		resolution_notes: string | null;
		resolved: boolean | null;
		resolved_at: string | null;
		resolved_by: string | null;
		response_time_ms: number | null;
		severity: string | null;
		table_name: string | null;
		total_tokens: number | null;
		updated_at: string;
		user_agent: string | null;
		user_id: string | null;
	};
	external_agent_callers: {
		caller_key: string;
		created_at: string;
		id: string;
		include_shared_projects: boolean;
		last_used_at: string | null;
		metadata: NonNullable<Json>;
		permission_requests_enabled: boolean;
		policy: NonNullable<Json>;
		project_scope_mode: string;
		provider: string;
		status: string;
		token_hash: string;
		token_prefix: string;
		updated_at: string;
		user_id: string;
	};
	external_agent_project_permissions: {
		access_mode: string;
		agent_oauth_grant_id: string | null;
		created_at: string;
		external_agent_caller_id: string;
		granted_at: string;
		granted_by: string | null;
		id: string;
		metadata: NonNullable<Json>;
		project_id: string;
		revoked_at: string | null;
		source: string;
		updated_at: string;
		user_id: string;
	};
	failed_payments: {
		amount_due: number;
		created_at: string | null;
		dunning_stage: string | null;
		failed_at: string;
		id: string;
		invoice_id: string;
		last_dunning_at: string | null;
		last_retry_at: string | null;
		resolution_type: string | null;
		resolved_at: string | null;
		retry_count: number | null;
		subscription_id: string | null;
		updated_at: string | null;
		user_id: string;
	};
	feature_flags: {
		created_at: string;
		enabled: boolean;
		enabled_at: string | null;
		feature_name: string;
		id: string;
		updated_at: string;
		user_id: string;
	};
	feedback: {
		category: string;
		created_at: string;
		feedback_text: string;
		id: string;
		rating: number | null;
		status: string | null;
		updated_at: string;
		user_agent: string | null;
		user_email: string | null;
		user_id: string | null;
		user_ip: unknown;
	};
	feedback_rate_limit: {
		first_submission: string | null;
		id: string;
		ip_address: unknown;
		is_blocked: boolean | null;
		last_submission: string | null;
		submission_count: number | null;
	};
	freshness_concerns: {
		close_reason: string | null;
		closed_at: string | null;
		closed_scan_id: string | null;
		created_at: string;
		detail: NonNullable<Json>;
		evidence: NonNullable<Json>;
		evidence_count: number;
		first_flag_id: string | null;
		first_seen_at: string;
		id: string;
		last_evidence_at: string;
		last_flag_id: string | null;
		last_probability: number;
		last_seen_at: string;
		peak_probability: number;
		project_id: string;
		score: number;
		seen_count: number;
		status: string;
		subject_id: string;
		subject_kind: string;
		subject_snapshot: Json | null;
		subject_title: string;
		subject_updated_at: string | null;
		surfaced_at: string | null;
		surfaced_scan_id: string | null;
		updated_at: string;
		user_id: string;
	};
	freshness_flags: {
		answers: NonNullable<Json>;
		applied_after_updated_at: string | null;
		applied_at: string | null;
		applied_via: string | null;
		change_kind: string | null;
		change_kind_probability: number | null;
		created_at: string;
		date_choice: string | null;
		date_choice_probability: number | null;
		disposition: string;
		disposition_reason: string | null;
		evidence: Json | null;
		features: NonNullable<Json>;
		id: string;
		model_used: string | null;
		outcome: string | null;
		outcome_at: string | null;
		outcome_source: string | null;
		probability: number;
		project_id: string;
		proposed_operation: Json | null;
		question_set_version: string;
		scan_id: string;
		status: string;
		subject_id: string;
		subject_kind: string;
		subject_snapshot: NonNullable<Json>;
		subject_title: string;
		subject_updated_at: string | null;
		suggestion_id: string | null;
		undo_operation: Json | null;
		undone_at: string | null;
		undone_by: string | null;
		updated_at: string;
		user_id: string;
	};
	freshness_radar_signals: {
		created_at: string;
		due_at: string;
		error_message: string | null;
		finished_at: string | null;
		first_turn_at: string;
		id: string;
		last_turn_at: string;
		last_turn_run_id: string | null;
		max_due_at: string;
		project_id_hints: string[];
		queue_job_id: string | null;
		session_id: string;
		started_at: string | null;
		status: string;
		turn_count: number;
		updated_at: string;
		user_id: string;
	};
	freshness_scans: {
		candidates_evaluated: number;
		candidates_total: number;
		card_message_id: string | null;
		counts: NonNullable<Json>;
		created_at: string;
		error_message: string | null;
		finished_at: string | null;
		id: string;
		info_chars: number;
		info_cursor_at: string | null;
		info_message_ids: string[];
		info_session_ids: string[];
		info_truncated: boolean;
		info_window_start: string | null;
		jev_cost_usd: number;
		jev_input_tokens: number;
		jev_latency_ms: number[];
		jev_requests: number;
		mode: string;
		model_requested: string | null;
		model_used: string | null;
		policy: NonNullable<Json>;
		policy_version: string;
		project_id: string;
		question_set_sha256: string;
		question_set_version: string;
		signal_id: string | null;
		skip_reason: string | null;
		started_at: string | null;
		status: string;
		trigger: string;
		trigger_session_id: string | null;
		updated_at: string;
		user_id: string;
	};
	freshness_track_scores: {
		answers: NonNullable<Json>;
		created_at: string;
		evidence_probability: number | null;
		facts: NonNullable<Json>;
		gauge: string;
		id: string;
		model_used: string | null;
		outcome: string | null;
		outcome_at: string | null;
		previous_gauge: string | null;
		project_id: string;
		question_set_version: string;
		scan_id: string;
		score: number | null;
		score_confidence: number | null;
		subject_id: string;
		subject_kind: string;
		subject_title: string;
		target_at: string | null;
		user_id: string;
	};
	google_agent_grants: {
		access_token_ciphertext: string;
		access_token_expires_at: string | null;
		connection_id: string;
		connection_kind: string;
		created_at: string;
		granted_scopes: string[];
		id: string;
		oauth_client_id: string;
		provider_account_id: string;
		refresh_token_ciphertext: string;
		refresh_token_expires_at: string | null;
		revision: string;
		status: string;
		updated_at: string;
		user_id: string;
	};
	google_agent_oauth_states: {
		code_verifier: string;
		connection_id: string;
		connection_kind: string;
		consumed_at: string | null;
		created_at: string;
		expires_at: string;
		nonce: string;
		oauth_client_id: string;
		provider_account_id: string;
		redirect_uri: string;
		state_hash: string;
		user_id: string;
	};
	homework_run_events: {
		created_at: string;
		event: NonNullable<Json>;
		id: string;
		iteration: number;
		run_id: string;
		seq: number;
	};
	homework_run_iterations: {
		artifacts: Json | null;
		branch_id: string | null;
		created_at: string;
		ended_at: string | null;
		error: string | null;
		error_fingerprint: string | null;
		id: string;
		iteration: number;
		metrics: NonNullable<Json>;
		progress_delta: Json | null;
		run_id: string;
		started_at: string | null;
		status: string;
		summary: string | null;
	};
	homework_runs: {
		budgets: NonNullable<Json>;
		chat_session_id: string | null;
		completed_at: string | null;
		completion_criteria: Json | null;
		created_at: string;
		duration_ms: number | null;
		id: string;
		iteration: number;
		last_error_fingerprint: string | null;
		max_iterations: number | null;
		metrics: NonNullable<Json>;
		objective: string;
		project_ids: string[] | null;
		report: Json | null;
		scope: string;
		started_at: string | null;
		status: string;
		stop_reason: Json | null;
		updated_at: string;
		user_id: string;
		workspace_document_id: string | null;
		workspace_project_id: string | null;
	};
	inbox_items: {
		action_kinds: string[];
		audience: string;
		blocked_reason: string | null;
		created_at: string;
		decided_at: string | null;
		expires_at: string | null;
		freshness_checked_at: string | null;
		freshness_flag_id: string | null;
		freshness_note: string | null;
		freshness_state: string;
		id: string;
		project_id: string | null;
		risk_tier: number | null;
		snoozed_until: string | null;
		source_ref_id: string;
		source_status: string | null;
		source_type: string;
		status: string;
		summary: string | null;
		title: string;
		updated_at: string;
		user_id: string | null;
	};
	invoices: {
		amount_due: number;
		amount_paid: number;
		created_at: string | null;
		currency: string | null;
		hosted_invoice_url: string | null;
		id: string;
		invoice_pdf: string | null;
		status: string;
		stripe_customer_id: string;
		stripe_invoice_id: string;
		subscription_id: string | null;
		user_id: string;
	};
	knowledge_account_absences: {
		created_at: string;
		entity_id: string;
		owner_user_id: string;
		platform: string;
	};
	knowledge_company_lookups: {
		answered_at: string | null;
		checked_at: string;
		chosen_key: string | null;
		created_at: string;
		entity_id: string;
		id: string;
		options: NonNullable<Json>;
		options_total: number;
		outcome: string;
		owner_user_id: string;
		question_status: string | null;
		run_id: string | null;
		updated_at: string;
	};
	knowledge_entities: {
		circle: string;
		circle_set_at: string | null;
		circle_source: string | null;
		created_at: string;
		created_via: string;
		edited_at: string | null;
		enriched_at: string | null;
		hidden_reason: string | null;
		id: string;
		image_url: string | null;
		is_self: boolean;
		kind: string;
		merged_into_id: string | null;
		name: string;
		normalized_name: string | null;
		normalized_org_name: string | null;
		owner_user_id: string | null;
		run_id: string | null;
		scope: string;
		status: string;
		summary: string | null;
		updated_at: string;
	};
	knowledge_entity_keys: {
		created_at: string;
		entity_id: string;
		fact_derived: boolean;
		id: string;
		key_type: string;
		key_value: string;
		owner_user_id: string | null;
		run_id: string | null;
		scope: string;
	};
	knowledge_fact_sources: {
		created_at: string;
		fact_id: string;
		qualifiers: NonNullable<Json>;
		quote: string | null;
		source_id: string;
	};
	knowledge_facts: {
		confidence: number;
		created_at: string;
		created_via: string;
		dedupe_key: string | null;
		entity_id: string;
		id: string;
		identity_keys: NonNullable<Json>;
		object_entity_id: string | null;
		observed_at: string;
		owner_user_id: string | null;
		predicate: string;
		qualifiers: NonNullable<Json>;
		run_id: string | null;
		scope: string;
		status: string;
		updated_at: string;
		valid_from: string | null;
		valid_to: string | null;
		value: Json | null;
		value_text: string | null;
	};
	knowledge_kinds: {
		created_at: string;
		description: string;
		key: string;
		label: string;
		plural_label: string;
		shareable: boolean;
		sort_order: number;
	};
	knowledge_mention_reads: {
		content_hash: string;
		owner_user_id: string;
		read_at: string;
		reader_version: number;
		record_id: string;
		record_kind: string;
	};
	knowledge_mentions: {
		content_hash: string | null;
		created_at: string;
		end_offset: number;
		entity_id: string;
		field: string;
		id: string;
		made_by: string;
		owner_user_id: string;
		prefix: string;
		record_id: string;
		record_kind: string;
		start_offset: number;
		status: string;
		suffix: string;
		text: string;
		updated_at: string;
	};
	knowledge_merge_candidates: {
		created_at: string;
		entity_a: string;
		entity_b: string;
		id: string;
		origin: string;
		owner_user_id: string;
		question: string | null;
		reason: string;
		resolved_at: string | null;
		score: number;
		status: string;
	};
	knowledge_merge_history: {
		created_at: string;
		id: string;
		kept_id: string;
		merged_id: string;
		original: NonNullable<Json>;
		owner_user_id: string;
	};
	knowledge_merge_undo: {
		batch_id: string | null;
		before: NonNullable<Json>;
		created: NonNullable<Json>;
		created_at: string;
		history_id: string | null;
		id: string;
		kept_id: string;
		merged_id: string;
		owner_user_id: string;
		undone_at: string | null;
	};
	knowledge_name_mentions: {
		candidate_ids: string[];
		id: string;
		kind: string;
		name: string;
		normalized_name: string;
		owner_user_id: string;
		quote: string | null;
		record_id: string;
		record_kind: string;
		resolved_entity_id: string | null;
		status: string;
		updated_at: string;
	};
	knowledge_predicates: {
		cardinality: string;
		created_at: string;
		description: string;
		inverse_label: string | null;
		key: string;
		label: string;
		object_kinds: string[];
		qualifier_keys: string[];
		shareable_subject_kinds: string[];
		sort_order: number;
		subject_kinds: string[];
		value_type: string;
	};
	knowledge_record_links: {
		created_at: string;
		created_via: string;
		entity_id: string;
		id: string;
		owner_user_id: string;
		quote: string | null;
		record_id: string;
		record_kind: string;
	};
	knowledge_research_hints: {
		created_at: string;
		domains: string[];
		entity_id: string;
		id: string;
		label: string;
		owner_user_id: string;
		polarity: string;
		run_id: string | null;
		urls: string[];
	};
	knowledge_run_targets: {
		cost_usd: number;
		created_at: string;
		entity_id: string;
		error: string | null;
		facts_added: number;
		fields: string[];
		finished_at: string | null;
		id: string;
		instructions: string | null;
		owner_user_id: string;
		phase: string | null;
		run_id: string;
		started_at: string | null;
		status: string;
		summary: string | null;
		updated_at: string;
	};
	knowledge_runs: {
		budget_usd: number | null;
		cost_usd: number;
		created_at: string;
		error: string | null;
		finished_at: string | null;
		id: string;
		input: NonNullable<Json>;
		owner_user_id: string;
		run_type: string;
		started_at: string | null;
		stats: NonNullable<Json>;
		status: string;
		title: string;
		updated_at: string;
	};
	knowledge_share_events: {
		actor_user_id: string | null;
		created_at: string;
		detail: NonNullable<Json>;
		event: string;
		id: string;
		owner_user_id: string;
		share_id: string;
	};
	knowledge_shares: {
		created_at: string;
		decided_at: string | null;
		duration: string;
		entity_id: string;
		expires_at: string | null;
		grantee_user_id: string | null;
		id: string;
		owner_user_id: string;
		predicates: string[];
		project_id: string | null;
		requested_by_user_id: string | null;
		revoked_at: string | null;
		status: string;
		updated_at: string;
		via: string;
		what: string;
	};
	knowledge_sources: {
		captured_at: string;
		content_hash: string | null;
		created_at: string;
		id: string;
		meta: NonNullable<Json>;
		owner_user_id: string | null;
		published_at: string | null;
		record_id: string | null;
		scope: string;
		source_type: string;
		title: string | null;
		url: string | null;
	};
	knowledge_tidy_batches: {
		actions: NonNullable<Json>;
		created_at: string;
		entity_id: string | null;
		id: string;
		owner_user_id: string;
		undone_at: string | null;
	};
	legacy_entity_mappings: {
		checksum: string | null;
		id: number;
		legacy_id: string;
		legacy_table: string;
		metadata: NonNullable<Json>;
		migrated_at: string;
		onto_id: string;
		onto_table: string;
	};
	legal_acceptance_intents: {
		accepted_at: string;
		client_ip: unknown;
		created_at: string;
		expires_at: string;
		id: string;
		intended_surface: string;
		privacy_version: string;
		terms_version: string;
		token_hash: string;
		used_at: string | null;
		used_by_user_id: string | null;
		user_agent: string | null;
	};
	legal_acceptances: {
		acceptance_surface: string;
		accepted_at: string;
		client_ip: unknown;
		created_at: string;
		id: string;
		intent_id: string;
		privacy_version: string;
		terms_version: string;
		user_agent: string | null;
		user_id: string;
	};
	link_filer_projects: {
		backfill_asked: number;
		backfilled_at: string | null;
		created_at: string;
		project_id: string;
		updated_at: string;
	};
	link_filing_decisions: {
		attempts: number;
		chat_session_id: string | null;
		confidence: number | null;
		created_at: string;
		edges_written: NonNullable<Json>;
		id: string;
		item_id: string;
		item_kind: string;
		options: NonNullable<Json>;
		outcome: string;
		policy_version: string;
		probabilities: NonNullable<Json>;
		project_id: string;
		run_id: string;
		suggestions: NonNullable<Json>;
		target_id: string | null;
		target_kind: string | null;
		updated_at: string;
		user_id: string;
	};
	llm_call_incidents: {
		created_at: string;
		duration_ms: number | null;
		ended_at: string | null;
		eventual: Json | null;
		generation_id: string | null;
		generation_stats: Json | null;
		http_status: number | null;
		id: string;
		kind: string;
		lane: string;
		logical_provider_round: number | null;
		model_requested: string;
		model_used: string | null;
		outcome: NonNullable<Json>;
		pass_role: string | null;
		project_id: string | null;
		provider: string | null;
		provider_attempt: number | null;
		reason: string;
		request_body: string;
		request_headers: NonNullable<Json>;
		request_sha256: string;
		response_body: string | null;
		response_headers: Json | null;
		response_truncated: boolean;
		route_id: string | null;
		session_id: string | null;
		started_at: string;
		timeline: NonNullable<Json>;
		turn_run_id: string | null;
		updated_at: string;
		usage_log_id: string | null;
		user_id: string | null;
	};
	llm_usage_logs: {
		brain_dump_id: string | null;
		brief_id: string | null;
		cache_write_tokens: number;
		cached_prompt_tokens: number;
		chat_session_id: string | null;
		client_turn_id: string | null;
		completion_tokens: number;
		created_at: string;
		error_message: string | null;
		id: string;
		input_cost_usd: number;
		max_tokens: number | null;
		metadata: Json | null;
		model_requested: string;
		model_used: string;
		openrouter_byok: boolean | null;
		openrouter_cache_status: string | null;
		openrouter_request_id: string | null;
		openrouter_upstream_inference_cost_usd: number | null;
		openrouter_usage_cost_usd: number | null;
		operation_type: string;
		output_cost_usd: number;
		profile: string | null;
		project_id: string | null;
		prompt_tokens: number;
		provider: string | null;
		rate_limit_remaining: number | null;
		reasoning_tokens: number;
		request_completed_at: string;
		request_started_at: string;
		response_time_ms: number;
		status: string;
		stream_run_id: string | null;
		streaming: boolean | null;
		task_id: string | null;
		temperature: number | null;
		total_cost_usd: number;
		total_tokens: number;
		turn_run_id: string | null;
		user_id: string;
	};
	llm_usage_summary: {
		avg_response_time_ms: number | null;
		created_at: string;
		failed_requests: number;
		id: string;
		max_response_time_ms: number | null;
		min_response_time_ms: number | null;
		models_used: Json | null;
		operations_breakdown: Json | null;
		successful_requests: number;
		summary_date: string;
		summary_type: string;
		total_completion_tokens: number;
		total_cost_usd: number;
		total_prompt_tokens: number;
		total_requests: number;
		total_tokens: number;
		updated_at: string;
		user_id: string;
	};
	migration_log: {
		batch_id: string | null;
		created_at: string;
		entity_type: string;
		error_category: string | null;
		error_message: string | null;
		id: number;
		last_retry_at: string | null;
		legacy_id: string | null;
		legacy_table: string | null;
		metadata: NonNullable<Json>;
		onto_id: string | null;
		onto_table: string | null;
		operation: string;
		org_id: string | null;
		retry_count: number | null;
		run_id: string;
		status: string;
		updated_at: string;
		user_id: string | null;
	};
	migration_platform_lock: {
		expires_at: string | null;
		id: number;
		locked_at: string | null;
		locked_by: string | null;
		run_id: string | null;
	};
	native_search_cache: {
		adapter_version: string;
		cache_key: string;
		created_at: string;
		expires_at: string;
		fetched_at: string | null;
		hit_count: number;
		last_hit_at: string | null;
		lease_expires_at: string | null;
		owner_token: string | null;
		provider: string | null;
		provider_credits: number | null;
		provider_request_id: string | null;
		response: Json | null;
		response_version: string;
		status: string;
		updated_at: string;
	};
	notification_deliveries: {
		attempts: number | null;
		channel: string;
		channel_identifier: string | null;
		clicked_at: string | null;
		correlation_id: string | null;
		created_at: string | null;
		delivered_at: string | null;
		event_id: string | null;
		external_id: string | null;
		failed_at: string | null;
		id: string;
		last_error: string | null;
		max_attempts: number | null;
		opened_at: string | null;
		payload: NonNullable<Json>;
		recipient_user_id: string;
		sent_at: string | null;
		status: string;
		subscription_id: string | null;
		tracking_id: string | null;
		updated_at: string | null;
	};
	notification_events: {
		actor_user_id: string | null;
		correlation_id: string | null;
		created_at: string | null;
		cycle_run_id: string | null;
		event_source: string;
		event_type: string;
		id: string;
		metadata: Json | null;
		payload: NonNullable<Json>;
		target_user_id: string | null;
	};
	notification_logs: {
		correlation_id: string;
		created_at: string;
		error_stack: string | null;
		id: string;
		level: string;
		message: string;
		metadata: Json | null;
		namespace: string | null;
		notification_delivery_id: string | null;
		notification_event_id: string | null;
		request_id: string | null;
		user_id: string | null;
	};
	notification_subscriptions: {
		admin_only: boolean | null;
		created_at: string | null;
		created_by: string | null;
		event_type: string;
		filters: Json | null;
		id: string;
		is_active: boolean | null;
		updated_at: string | null;
		user_id: string;
	};
	notification_tracking_links: {
		click_count: number | null;
		created_at: string | null;
		delivery_id: string;
		destination_url: string;
		first_clicked_at: string | null;
		id: string;
		last_clicked_at: string | null;
		metadata: Json | null;
		short_code: string;
	};
	onto_actors: {
		account_deleted_at: string | null;
		created_at: string;
		email: string | null;
		id: string;
		kind: string;
		metadata: NonNullable<Json>;
		name: string;
		org_id: string | null;
		user_id: string | null;
	};
	onto_artifact_versions: {
		artifact_id: string;
		body: string;
		body_hash: string;
		change_source: string;
		created_at: string;
		created_by: string | null;
		data: NonNullable<Json>;
		data_source: string;
		id: string;
		number: number;
		request: string | null;
		restore_of_version: number | null;
		shell_version: number;
		source_card_id: string | null;
		title: string;
	};
	onto_artifacts: {
		created_at: string;
		created_by: string | null;
		deleted_at: string | null;
		head_version: number;
		id: string;
		origin: string;
		project_id: string;
		source: NonNullable<Json>;
		title: string;
		updated_at: string;
	};
	onto_asset_links: {
		asset_id: string;
		created_at: string;
		created_by: string;
		entity_id: string;
		entity_kind: string;
		id: string;
		project_id: string;
		props: NonNullable<Json>;
		role: string;
	};
	onto_asset_pages: {
		asset_id: string;
		created_at: string;
		id: string;
		image_height: number | null;
		image_path: string | null;
		image_width: number | null;
		page_number: number;
		picture_claimed_at: string | null;
		picture_error: string | null;
		picture_kind: string;
		picture_model: string | null;
		picture_read_at: string | null;
		picture_status: string;
		picture_text: string | null;
		search_vector: unknown;
		text: string;
		updated_at: string;
	};
	onto_assets: {
		alt_text: string | null;
		caption: string | null;
		checksum_sha256: string | null;
		content_type: string;
		created_at: string;
		created_by: string;
		deleted_at: string | null;
		extracted_text: string | null;
		extracted_text_source: string;
		extracted_text_updated_at: string | null;
		extracted_text_updated_by: string | null;
		extraction_metadata: NonNullable<Json>;
		extraction_summary: string | null;
		file_size_bytes: number;
		height: number | null;
		id: string;
		kind: string;
		metadata: NonNullable<Json>;
		ocr_completed_at: string | null;
		ocr_error: string | null;
		ocr_model: string | null;
		ocr_started_at: string | null;
		ocr_status: string;
		ocr_version: number;
		original_filename: string | null;
		project_id: string;
		search_vector: unknown;
		storage_bucket: string;
		storage_path: string;
		storage_project_id: string;
		updated_at: string;
		width: number | null;
	};
	onto_assignments: {
		actor_id: string;
		created_at: string;
		id: string;
		object_id: string;
		object_kind: string;
		role_key: string;
	};
	onto_braindumps: {
		chat_session_id: string | null;
		content: string;
		created_at: string;
		deleted_at: string | null;
		error_message: string | null;
		id: string;
		metadata: Json | null;
		processed_at: string | null;
		status: string;
		summary: string | null;
		title: string | null;
		topics: string[] | null;
		updated_at: string;
		user_id: string;
	};
	onto_comment_mentions: {
		comment_id: string;
		created_at: string;
		id: string;
		mentioned_user_id: string;
		notification_id: string | null;
	};
	onto_comment_read_states: {
		actor_id: string;
		entity_id: string;
		entity_type: string;
		id: string;
		last_read_at: string;
		last_read_comment_id: string | null;
		project_id: string;
		root_id: string;
		updated_at: string;
	};
	onto_comments: {
		body: string;
		body_format: string;
		created_at: string;
		created_by: string;
		deleted_at: string | null;
		edited_at: string | null;
		entity_id: string;
		entity_type: string;
		id: string;
		metadata: NonNullable<Json>;
		parent_id: string | null;
		project_id: string;
		root_id: string;
		updated_at: string;
	};
	onto_document_proposals: {
		applied_at: string | null;
		applied_by_actor_id: string | null;
		base_content_hash: string;
		conflict_reason: string | null;
		created_at: string;
		created_by_actor_id: string;
		document_id: string;
		id: string;
		instruction: string;
		patch: NonNullable<Json>;
		patch_hash: string;
		project_id: string;
		result_content_hash: string;
		status: string;
		updated_at: string;
		version_warning: string | null;
	};
	onto_document_rows: {
		cell_meta: NonNullable<Json>;
		cells: NonNullable<Json>;
		created_at: string;
		created_by: string | null;
		deleted_at: string | null;
		document_id: string;
		id: string;
		position: number;
		row_number: number;
		updated_at: string;
		updated_by: string | null;
		version: number;
	};
	onto_document_share_people: {
		access: string;
		created_at: string;
		email: string;
		first_opened_at: string | null;
		id: string;
		invited_by: string | null;
		last_emailed_at: string | null;
		last_opened_at: string | null;
		removed_at: string | null;
		share_id: string;
		updated_at: string;
		user_id: string | null;
	};
	onto_document_share_requests: {
		created_at: string;
		decided_at: string | null;
		decided_by: string | null;
		id: string;
		share_id: string;
		status: string;
		updated_at: string;
		user_id: string;
	};
	onto_document_shares: {
		created_at: string;
		created_by: string | null;
		document_id: string;
		id: string;
		include_children: boolean;
		link_access: string;
		token_hash: string;
		updated_at: string;
	};
	onto_document_versions: {
		created_at: string;
		created_by: string;
		document_id: string;
		embedding: string | null;
		id: string;
		number: number;
		props: NonNullable<Json>;
		storage_uri: string;
	};
	onto_documents: {
		archived_at: string | null;
		children: Json | null;
		content: string | null;
		content_hash: string | null;
		created_at: string;
		created_by: string;
		deleted_at: string | null;
		description: string | null;
		digest: Json | null;
		id: string;
		outline: Json | null;
		project_id: string;
		props: NonNullable<Json>;
		search_vector: unknown;
		state_key: string;
		title: string;
		type_key: string;
		updated_at: string;
	};
	onto_edges: {
		created_at: string;
		dst_id: string;
		dst_kind: string;
		id: string;
		project_id: string;
		props: NonNullable<Json>;
		rel: string;
		src_id: string;
		src_kind: string;
	};
	onto_embeddings: {
		chunk_anchor: string | null;
		chunk_index: number;
		content_hash: string;
		content_text: string;
		embedding: string;
		embedding_model: string;
		entity_id: string;
		entity_type: string;
		id: string;
		project_id: string;
		updated_at: string;
	};
	onto_event_sync: {
		calendar_id: string | null;
		calendar_source_id: string | null;
		created_at: string;
		event_id: string;
		external_calendar_id: string | null;
		external_event_id: string;
		id: string;
		last_synced_at: string | null;
		project_calendar_id: string | null;
		provider: string;
		sync_error: string | null;
		sync_status: string;
		sync_token: string | null;
		updated_at: string;
		user_id: string | null;
	};
	onto_events: {
		all_day: boolean;
		created_at: string;
		created_by: string;
		deleted_at: string | null;
		description: string | null;
		end_at: string | null;
		external_link: string | null;
		facet_context: string | null;
		facet_scale: string | null;
		facet_stage: string | null;
		id: string;
		last_synced_at: string | null;
		location: string | null;
		org_id: string | null;
		owner_entity_id: string | null;
		owner_entity_type: string;
		project_id: string | null;
		props: NonNullable<Json>;
		recurrence: NonNullable<Json>;
		start_at: string;
		state_key: string;
		sync_error: string | null;
		sync_status: string;
		timezone: string | null;
		title: string;
		type_key: string;
		updated_at: string;
	};
	onto_facet_definitions: {
		allowed_values: NonNullable<Json>;
		applies_to: string[];
		created_at: string;
		description: string | null;
		is_multi_value: boolean | null;
		is_required: boolean | null;
		key: string;
		name: string;
	};
	onto_facet_values: {
		color: string | null;
		created_at: string;
		description: string | null;
		facet_key: string;
		icon: string | null;
		id: string;
		label: string;
		parent_value_id: string | null;
		sort_order: number | null;
		value: string;
	};
	onto_goals: {
		archived_at: string | null;
		completed_at: string | null;
		created_at: string;
		created_by: string;
		deleted_at: string | null;
		description: string | null;
		goal: string | null;
		id: string;
		name: string;
		project_id: string;
		props: NonNullable<Json>;
		search_vector: unknown;
		state_key: string;
		target_date: string | null;
		type_key: string | null;
		updated_at: string | null;
	};
	onto_insights: {
		created_at: string;
		derived_from_signal_id: string | null;
		id: string;
		project_id: string;
		props: NonNullable<Json>;
		title: string;
	};
	onto_metric_points: {
		created_at: string;
		id: string;
		metric_id: string;
		numeric_value: number;
		props: NonNullable<Json>;
		ts: string;
	};
	onto_metrics: {
		created_at: string;
		created_by: string;
		definition: string | null;
		id: string;
		name: string;
		project_id: string;
		props: NonNullable<Json>;
		type_key: string | null;
		unit: string;
	};
	onto_milestones: {
		archived_at: string | null;
		completed_at: string | null;
		created_at: string;
		created_by: string;
		deleted_at: string | null;
		description: string | null;
		due_at: string | null;
		due_date: string | null;
		id: string;
		milestone: string | null;
		project_id: string;
		props: NonNullable<Json>;
		search_vector: unknown;
		state_key: string;
		title: string;
		type_key: string | null;
		updated_at: string | null;
	};
	onto_organize_batches: {
		created_at: string;
		effects: NonNullable<Json>;
		id: string;
		inverse_of: string | null;
		manifest: NonNullable<Json>;
		plan: NonNullable<Json>;
		project_ids: string[];
		receipt: NonNullable<Json>;
		request_hash: string;
		user_id: string;
	};
	onto_permissions: {
		access: string;
		actor_id: string | null;
		created_at: string;
		id: string;
		object_id: string;
		object_kind: string;
		role_key: string | null;
	};
	onto_plans: {
		archived_at: string | null;
		created_at: string;
		created_by: string;
		deleted_at: string | null;
		description: string | null;
		facet_context: string | null;
		facet_scale: string | null;
		facet_stage: string | null;
		id: string;
		name: string;
		plan: string | null;
		project_id: string;
		props: NonNullable<Json>;
		search_vector: unknown;
		state_key: string;
		type_key: string;
		updated_at: string;
	};
	onto_project_fold_manifests: {
		created_at: string;
		destination_project_id: string;
		folder_document_id: string | null;
		id: string;
		manifest: NonNullable<Json>;
		receipt: NonNullable<Json>;
		request_hash: string;
		source_project_id: string;
		source_state: NonNullable<Json>;
		unfold_receipt: Json | null;
		unfolded_at: string | null;
		user_id: string;
	};
	onto_project_icon_candidates: {
		candidate_index: number;
		concept: string;
		created_at: string;
		generation_id: string;
		id: string;
		llm_model: string | null;
		project_id: string;
		selected_at: string | null;
		svg_byte_size: number;
		svg_raw: string;
		svg_sanitized: string;
	};
	onto_project_icon_generations: {
		candidate_count: number;
		completed_at: string | null;
		created_at: string;
		error_message: string | null;
		id: string;
		project_id: string;
		requested_by: string;
		selected_candidate_id: string | null;
		status: string;
		steering_prompt: string | null;
		trigger_source: string;
		updated_at: string;
	};
	onto_project_invite_links: {
		access: string;
		agent_access: string;
		created_at: string;
		created_by_actor_id: string | null;
		expires_at: string;
		id: string;
		join_count: number;
		last_joined_at: string | null;
		project_id: string;
		revoked_at: string | null;
		revoked_reason: string | null;
		role_key: string;
		token_hash: string;
		updated_at: string;
	};
	onto_project_invites: {
		accepted_at: string | null;
		accepted_by_actor_id: string | null;
		access: string;
		agent_access: string;
		created_at: string;
		declined_at: string | null;
		expires_at: string;
		id: string;
		invited_by_actor_id: string | null;
		invitee_email: string;
		invitee_handle: string | null;
		invitee_user_id: string | null;
		project_id: string;
		role_key: string;
		status: string;
		token_hash: string;
	};
	onto_project_logs: {
		action: string;
		after_data: Json | null;
		agent_call_session_id: string | null;
		agent_run_id: string | null;
		before_data: Json | null;
		change_channel: string | null;
		change_source: string | null;
		changed_by: string;
		changed_by_actor_id: string | null;
		chat_session_id: string | null;
		created_at: string;
		entity_id: string;
		entity_type: string;
		external_agent_caller_id: string | null;
		id: string;
		project_id: string;
	};
	onto_project_member_visits: {
		actor_id: string;
		last_opened_at: string;
		last_seen_at: string | null;
		prior_opened_at: string | null;
		project_id: string;
		viewing_id: string | null;
		viewing_type: string | null;
	};
	onto_project_members: {
		access: string;
		actor_id: string;
		added_by_actor_id: string | null;
		agent_access: string;
		created_at: string;
		id: string;
		joined_via_invite_link_id: string | null;
		project_id: string;
		removed_at: string | null;
		removed_by_actor_id: string | null;
		role_description: string | null;
		role_key: string;
		role_name: string | null;
	};
	onto_project_structure_history: {
		change_type: string;
		changed_at: string | null;
		changed_by: string | null;
		doc_structure: NonNullable<Json>;
		id: string;
		project_id: string;
		version: number;
	};
	onto_projects: {
		archived_at: string | null;
		created_at: string;
		created_by: string;
		deleted_at: string | null;
		description: string | null;
		doc_structure: Json | null;
		end_at: string | null;
		external_agent_access: string;
		facet_context: string | null;
		facet_scale: string | null;
		facet_stage: string | null;
		icon_concept: string | null;
		icon_emoji: Json | null;
		icon_generated_at: string | null;
		icon_generation_prompt: string | null;
		icon_generation_source: string | null;
		icon_svg: string | null;
		id: string;
		is_public: boolean | null;
		kind: string;
		merged_into_project_id: string | null;
		name: string;
		next_step_long: string | null;
		next_step_short: string | null;
		next_step_source: string | null;
		next_step_updated_at: string | null;
		org_id: string | null;
		parent_project_id: string | null;
		props: NonNullable<Json>;
		search_vector: unknown;
		shared_folder_document_id: string | null;
		start_at: string | null;
		state_key: string;
		type_key: string;
		updated_at: string;
	};
	onto_public_page_review_attempts: {
		admin_decision: string | null;
		admin_decision_at: string | null;
		admin_decision_by: string | null;
		admin_decision_reason: string | null;
		created_at: string;
		created_by: string;
		document_id: string;
		id: string;
		image_findings: NonNullable<Json>;
		policy_version: string;
		project_id: string;
		public_page_id: string | null;
		reasons: NonNullable<Json>;
		review_metadata: NonNullable<Json>;
		source: string;
		status: string;
		summary: string | null;
		text_findings: NonNullable<Json>;
	};
	onto_public_page_slug_history: {
		changed_at: string;
		changed_by: string | null;
		id: string;
		new_slug: string;
		old_slug: string;
		project_id: string;
		public_page_id: string;
	};
	onto_public_page_views: {
		created_at: string;
		id: string;
		is_author: boolean;
		public_page_id: string;
		referrer: string | null;
		session_id: string | null;
		viewed_at: string;
		viewer_hash: string | null;
	};
	onto_public_pages: {
		created_at: string;
		created_by: string;
		deleted_at: string | null;
		document_id: string;
		id: string;
		last_live_sync_at: string | null;
		last_live_sync_error: string | null;
		last_unpublished_at: string | null;
		live_sync_enabled: boolean;
		noindex: boolean;
		project_id: string;
		public_status: string;
		published_at: string | null;
		published_by: string | null;
		published_content: string | null;
		published_description: string | null;
		published_props: NonNullable<Json>;
		published_version_number: number | null;
		slug: string;
		slug_base: string | null;
		slug_prefix: string | null;
		status: string;
		summary: string | null;
		title: string;
		updated_at: string;
		updated_by: string;
		view_count_30d: number;
		view_count_30d_updated_at: string | null;
		view_count_all: number;
		visibility: string;
	};
	onto_requirements: {
		created_at: string;
		created_by: string;
		deleted_at: string | null;
		id: string;
		priority: number | null;
		project_id: string;
		props: NonNullable<Json>;
		search_vector: unknown;
		text: string;
		type_key: string;
		updated_at: string | null;
	};
	onto_risks: {
		archived_at: string | null;
		content: string | null;
		created_at: string;
		created_by: string;
		deleted_at: string | null;
		id: string;
		impact: string;
		mitigated_at: string | null;
		probability: number | null;
		project_id: string;
		props: NonNullable<Json>;
		search_vector: unknown;
		state_key: string;
		title: string;
		type_key: string | null;
		updated_at: string | null;
	};
	onto_signals: {
		channel: string;
		created_at: string;
		id: string;
		payload: NonNullable<Json>;
		project_id: string;
		ts: string;
	};
	onto_sources: {
		captured_at: string | null;
		created_at: string;
		created_by: string;
		id: string;
		project_id: string;
		props: NonNullable<Json>;
		snapshot_uri: string | null;
		uri: string;
	};
	onto_task_assignees: {
		assigned_by_actor_id: string;
		assignee_actor_id: string;
		created_at: string;
		id: string;
		project_id: string;
		source: string;
		task_id: string;
	};
	onto_task_entities: {
		about: string | null;
		confidence: string;
		created_at: string;
		data: NonNullable<Json>;
		display: string;
		extractor_version: number | null;
		id: string;
		in_text: boolean;
		kind: string;
		natural_key: string;
		position: number;
		project_id: string;
		quote: string | null;
		role: string;
		source: string;
		source_hash: string | null;
		status: string;
		status_changed_at: string | null;
		task_id: string;
		updated_at: string;
		value: string;
	};
	onto_task_entity_state: {
		entity_count: number;
		error: string | null;
		extracted_at: string;
		extractor_version: number;
		model: string | null;
		outcome: string;
		project_id: string;
		source_hash: string;
		task_id: string;
	};
	onto_tasks: {
		archived_at: string | null;
		completed_at: string | null;
		created_at: string;
		created_by: string;
		deleted_at: string | null;
		description: string | null;
		due_at: string | null;
		due_date: string | null;
		facet_scale: string | null;
		id: string;
		idempotency_key: string | null;
		priority: number | null;
		project_id: string;
		props: NonNullable<Json>;
		search_vector: unknown;
		start_at: string | null;
		start_date: string | null;
		state_key: string;
		title: string;
		type_key: string;
		updated_at: string;
	};
	ontology_brief_entities: {
		created_at: string;
		daily_brief_id: string;
		entity_id: string;
		entity_kind: string;
		id: string;
		project_id: string | null;
		role: string | null;
	};
	ontology_daily_briefs: {
		actor_id: string;
		audio_duration_ms: number | null;
		audio_error: string | null;
		audio_generated_at: string | null;
		audio_generation_ms: number | null;
		audio_generation_started_at: string | null;
		audio_model: string | null;
		audio_requested_at: string | null;
		audio_status: string;
		audio_storage_path: string | null;
		audio_voice: string | null;
		brief_date: string;
		created_at: string;
		executive_summary: string;
		generation_completed_at: string | null;
		generation_error: string | null;
		generation_started_at: string | null;
		generation_status: string;
		id: string;
		llm_analysis: string | null;
		metadata: NonNullable<Json>;
		priority_actions: string[] | null;
		updated_at: string;
		user_id: string;
	};
	ontology_project_briefs: {
		brief_content: string;
		created_at: string;
		daily_brief_id: string;
		id: string;
		metadata: NonNullable<Json>;
		project_id: string;
		updated_at: string;
	};
	payment_methods: {
		card_brand: string | null;
		card_last4: string | null;
		created_at: string | null;
		id: string;
		is_default: boolean | null;
		stripe_payment_method_id: string;
		type: string;
		updated_at: string | null;
		user_id: string;
	};
	people_requests: {
		agent_access_requested: string | null;
		created_at: string;
		decided_at: string | null;
		decision: Json | null;
		expires_at: string;
		from_user_id: string;
		id: string;
		kind: string;
		note: string | null;
		project_hint: string | null;
		project_id: string | null;
		requested_items: Json | null;
		role_requested: string;
		settled_elsewhere: boolean;
		status: string;
		to_user_id: string;
		via: string;
		via_agent_label: string | null;
		via_caller_id: string | null;
		via_invite_link_id: string | null;
		via_oauth_grant_id: string | null;
	};
	phase_tasks: {
		assignment_reason: string | null;
		created_at: string;
		id: string;
		order: number;
		phase_id: string;
		suggested_start_date: string | null;
		task_id: string;
	};
	phases: {
		created_at: string;
		description: string | null;
		end_date: string;
		id: string;
		name: string;
		order: number;
		project_id: string;
		scheduling_method: string | null;
		start_date: string;
		updated_at: string;
		user_id: string;
	};
	privacy_purge_failures: {
		attempts: number;
		first_failed_at: string;
		last_failed_at: string;
		row_id: string;
		source_table: string;
		sqlstate: string;
	};
	profile_access_audit: {
		access_type: string;
		actor_id: string | null;
		context_type: string | null;
		created_at: string;
		document_ids: Json | null;
		id: string;
		profile_id: string;
		reason: string | null;
	};
	profile_document_embeddings: {
		created_at: string;
		document_id: string;
		embedding: string;
		embedding_dim: number;
		id: string;
		model_key: string;
		updated_at: string;
	};
	profile_document_sources: {
		created_at: string;
		document_version_id: string;
		fragment_id: string | null;
		id: string;
		source_id: string | null;
		source_type: string;
	};
	profile_document_versions: {
		change_type: string | null;
		content: string | null;
		created_at: string;
		created_by: string | null;
		document_id: string;
		id: string;
		merge_run_id: string | null;
		number: number;
	};
	profile_documents: {
		content: string | null;
		created_at: string;
		deleted_at: string | null;
		id: string;
		profile_id: string;
		props: NonNullable<Json>;
		search_vector: unknown;
		sensitivity: string;
		summary: string | null;
		title: string;
		type_key: string;
		updated_at: string;
		usage_scope: string;
	};
	profile_fragments: {
		category: string;
		confidence: number;
		content: string;
		created_at: string;
		extracted_from_message_ids: Json | null;
		fingerprint_hash: string;
		id: string;
		idempotency_key: string;
		profile_id: string;
		sensitivity: string;
		source_id: string | null;
		source_type: string;
		status: string;
		suggested_chapter_id: string | null;
		suggested_chapter_title: string | null;
	};
	project_access_events: {
		after: Json | null;
		before: Json | null;
		by_actor_id: string | null;
		created_at: string;
		id: string;
		invite_id: string | null;
		kind: string;
		occurred_at: string;
		project_id: string;
		subject_actor_id: string | null;
		via: string | null;
	};
	project_agent_settings: {
		editor_agents_write: boolean;
		project_id: string;
		updated_at: string;
	};
	project_audit_suggestions: {
		audit_id: string;
		created_at: string;
		id: string;
		role: string;
		suggestion_id: string;
	};
	project_audit_trigger_evaluations: {
		burst_score: number | null;
		changed_entity_count: number | null;
		cooldown_until: string | null;
		created_at: string;
		created_audit_id: string | null;
		created_loop_run_id: string | null;
		decision: string;
		eligible: boolean;
		evaluated_at: string;
		id: string;
		last_audit_id: string | null;
		major_change_count: number | null;
		maturity_snapshot: NonNullable<Json>;
		project_id: string;
		project_size_class: string;
		quiet_until: string | null;
		reason_summary: string;
		trigger_reason: string;
		user_id: string;
	};
	project_audits: {
		archived_at: string | null;
		audit_depth: string;
		change_summary: NonNullable<Json>;
		chat_session_id: string | null;
		cost_usd: number | null;
		created_at: string;
		delivery_confidence: string;
		dimensions: NonNullable<Json>;
		error_message: string | null;
		evidence_refs: NonNullable<Json>;
		finished_at: string | null;
		generated_suggestion_count: number;
		id: string;
		loop_run_id: string | null;
		model_used: string | null;
		open_questions: NonNullable<Json>;
		project_id: string;
		project_size_class: string;
		project_snapshot_fingerprint: string | null;
		project_thesis: string | null;
		recommendations: NonNullable<Json>;
		reviewed_at: string | null;
		risks: NonNullable<Json>;
		started_at: string | null;
		status: string;
		summary: string;
		superseded_by: string | null;
		top_actions: NonNullable<Json>;
		top_findings: NonNullable<Json>;
		trigger_reason: string;
		trigger_snapshot: NonNullable<Json>;
		unresolved_suggestion_count: number;
		updated_at: string;
		user_id: string;
	};
	project_brief_templates: {
		context_snapshot: Json | null;
		created_at: string | null;
		description: string | null;
		generated_by: string | null;
		generation_model: string | null;
		id: string;
		in_use: boolean | null;
		is_default: boolean | null;
		metadata: Json | null;
		name: string;
		project_id: string | null;
		template_content: string;
		updated_at: string | null;
		user_id: string | null;
		variables: Json | null;
	};
	project_calendars: {
		calendar_id: string;
		calendar_name: string;
		calendar_source_id: string | null;
		color_id: string | null;
		created_at: string | null;
		hex_color: string | null;
		id: string;
		inbound_backfilled_at: string | null;
		is_primary: boolean | null;
		last_synced_at: string | null;
		project_id: string;
		provider_resource_managed: boolean;
		sync_enabled: boolean | null;
		sync_error: string | null;
		sync_status: string | null;
		updated_at: string | null;
		user_id: string;
		visibility: string | null;
	};
	project_context_snapshot: {
		compute_ms: number | null;
		computed_at: string;
		created_at: string;
		project_id: string;
		snapshot: NonNullable<Json>;
		snapshot_version: number;
		source_updated_at: string | null;
		updated_at: string;
	};
	project_context_snapshot_metrics: {
		computed_at: string;
		duration_ms: number | null;
		error_message: string | null;
		id: string;
		project_id: string;
		queue_job_id: string | null;
		snapshot_version: number;
		status: string;
	};
	project_daily_briefs: {
		brief_content: string;
		brief_date: string;
		created_at: string;
		generation_completed_at: string | null;
		generation_error: string | null;
		generation_started_at: string | null;
		generation_status: string;
		id: string;
		metadata: Json | null;
		project_id: string;
		template_id: string | null;
		updated_at: string;
		user_id: string;
	};
	project_drafts: {
		calendar_color_id: string | null;
		calendar_settings: Json | null;
		calendar_sync_enabled: boolean | null;
		chat_session_id: string | null;
		completed_at: string | null;
		context: string | null;
		core_goals_momentum: string | null;
		core_harmony_integration: string | null;
		core_integrity_ideals: string | null;
		core_meaning_identity: string | null;
		core_opportunity_freedom: string | null;
		core_people_bonds: string | null;
		core_power_resources: string | null;
		core_reality_understanding: string | null;
		core_trust_safeguards: string | null;
		created_at: string | null;
		description: string | null;
		dimensions_covered: string[] | null;
		end_date: string | null;
		executive_summary: string | null;
		finalized_project_id: string | null;
		id: string;
		name: string | null;
		question_count: number | null;
		slug: string | null;
		source: string | null;
		source_metadata: Json | null;
		start_date: string | null;
		status: string | null;
		tags: string[] | null;
		updated_at: string | null;
		user_id: string;
	};
	project_loop_runs: {
		brief: Json | null;
		chat_session_id: string | null;
		cost_usd: number | null;
		created_at: string;
		error_message: string | null;
		finished_at: string | null;
		id: string;
		project_id: string;
		queue_job_id: string | null;
		started_at: string | null;
		status: string;
		suggestion_count: number;
		summary: string | null;
		trigger_reason: string;
		updated_at: string;
		user_id: string;
	};
	project_nest_settings: {
		hidden_from_parent_members: boolean;
		project_id: string;
		updated_at: string;
	};
	project_notification_batches: {
		action_counts: NonNullable<Json>;
		actor_counts: NonNullable<Json>;
		attempts: number;
		created_at: string;
		event_count: number;
		flush_after: string;
		flushed_at: string | null;
		flushed_event_id: string | null;
		id: string;
		last_error: string | null;
		latest_event_at: string;
		project_id: string;
		recipient_user_id: string;
		status: string;
		updated_at: string;
		window_end: string;
		window_start: string;
	};
	project_questions: {
		answer_brain_dump_id: string | null;
		answered_at: string | null;
		ask_after: string | null;
		category: string | null;
		context: string | null;
		created_at: string;
		expected_outcome: string | null;
		id: string;
		priority: string | null;
		project_id: string | null;
		question: string;
		shown_to_user_count: number;
		source: string | null;
		source_field: string | null;
		status: string | null;
		triggers: Json | null;
		updated_at: string;
		user_id: string;
	};
	project_review_signals: {
		activity_score: number;
		created_at: string;
		due_at: string;
		entity_count: number;
		entity_ids: string[];
		entity_type: string | null;
		error_message: string | null;
		finished_at: string | null;
		id: string;
		last_seen_at: string;
		metadata: NonNullable<Json>;
		operation_ids: string[];
		operation_kind: string | null;
		origin: string | null;
		processed_audit_id: string | null;
		processed_loop_run_id: string | null;
		project_id: string;
		queue_job_id: string | null;
		review_policy: string;
		signal_count: number;
		source: string;
		started_at: string | null;
		status: string;
		updated_at: string;
		user_id: string;
	};
	project_suggestions: {
		agent_run_id: string | null;
		applied_at: string | null;
		chat_session_id: string | null;
		confidence: number | null;
		created_at: string;
		decided_at: string | null;
		depends_on: string | null;
		evidence_refs: NonNullable<Json>;
		freshness_scan_id: string | null;
		freshness_state: string;
		id: string;
		kind: string;
		lineage_id: string | null;
		operations: NonNullable<Json>;
		preview: Json | null;
		project_id: string;
		rationale: string | null;
		result: Json | null;
		reversible: boolean | null;
		risk_tier: number;
		rollup: Json | null;
		run_id: string | null;
		sort_order: number;
		source_fingerprint: string | null;
		status: string;
		title: string;
		undo_operations: Json | null;
		updated_at: string;
		user_feedback: Json | null;
		why_now: string | null;
	};
	project_synthesis: {
		applied_at: string | null;
		created_at: string;
		generation_duration_ms: number | null;
		generation_model: string | null;
		id: string;
		insights: string | null;
		operations_count: number | null;
		project_id: string;
		status: string | null;
		synthesis_content: NonNullable<Json>;
		updated_at: string;
		user_id: string;
	};
	projects: {
		calendar_color_id: string | null;
		calendar_settings: Json | null;
		calendar_sync_enabled: boolean | null;
		context: string | null;
		core_context_descriptions: Json | null;
		core_goals_momentum: string | null;
		core_harmony_integration: string | null;
		core_integrity_ideals: string | null;
		core_meaning_identity: string | null;
		core_opportunity_freedom: string | null;
		core_people_bonds: string | null;
		core_power_resources: string | null;
		core_reality_understanding: string | null;
		core_trust_safeguards: string | null;
		created_at: string;
		description: string | null;
		end_date: string | null;
		executive_summary: string | null;
		id: string;
		name: string;
		slug: string;
		source: string | null;
		source_metadata: Json | null;
		start_date: string | null;
		status: string;
		tags: string[] | null;
		updated_at: string;
		user_id: string;
	};
	projects_history: {
		created_at: string | null;
		created_by: string | null;
		history_id: string;
		is_first_version: boolean | null;
		project_data: NonNullable<Json>;
		project_id: string;
		version_number: number;
	};
	push_subscriptions: {
		app_version: string | null;
		auth_key: string | null;
		created_at: string | null;
		device_name: string | null;
		endpoint: string;
		id: string;
		is_active: boolean | null;
		last_used_at: string | null;
		p256dh_key: string | null;
		platform: string;
		provider: string;
		user_agent: string | null;
		user_id: string;
	};
	queue_jobs: {
		attempts: number | null;
		completed_at: string | null;
		created_at: string;
		dedup_key: string | null;
		error_message: string | null;
		id: string;
		job_type: string;
		max_attempts: number | null;
		metadata: Json | null;
		priority: number | null;
		processed_at: string | null;
		processing_token: string | null;
		queue_job_id: string;
		result: Json | null;
		scheduled_for: string;
		started_at: string | null;
		status: string;
		updated_at: string | null;
		user_id: string;
	};
	recurring_task_instances: {
		calendar_event_id: string | null;
		calendar_source_id: string | null;
		completed_at: string | null;
		created_at: string | null;
		id: string;
		instance_date: string;
		notes: string | null;
		skipped: boolean | null;
		status: string | null;
		task_id: string;
		updated_at: string | null;
		user_id: string | null;
	};
	recurring_task_migration_log: {
		created_at: string | null;
		error_message: string | null;
		id: string;
		migration_type: string;
		new_calendar_event_id: string | null;
		new_recurrence_ends: string | null;
		old_calendar_event_id: string | null;
		old_recurrence_ends: string | null;
		project_id: string | null;
		status: string;
		task_id: string;
		updated_at: string | null;
		user_id: string;
	};
	retargeting_founder_pilot_members: {
		batch_id: string | null;
		campaign_id: string;
		cohort_frozen_at: string;
		cohort_id: string;
		cohort_size: number;
		conversion_window_days: number;
		created_at: string;
		email: string;
		first_14d_activity_count: number;
		first_activity_at: string | null;
		holdout: boolean;
		id: string;
		last_meaningful_activity_at: string | null;
		last_outbound_email_at: string | null;
		last_seen_at: string | null;
		lifetime_activity_count: number;
		manual_stop: boolean;
		manual_stop_at: string | null;
		manual_stop_reason: string | null;
		name: string | null;
		notes: string | null;
		pilot_segment: string;
		prioritized_rank: number;
		reply_recorded_at: string | null;
		reply_status: string;
		touch_1_sent_at: string | null;
		touch_2_sent_at: string | null;
		touch_3_sent_at: string | null;
		updated_at: string;
		user_id: string;
		variant: string;
	};
	retargeting_founder_pilot_sends: {
		batch_id: string;
		campaign_id: string;
		cohort_id: string;
		created_at: string;
		email_id: string | null;
		failed_at: string | null;
		failure_reason: string | null;
		id: string;
		member_id: string;
		metadata: NonNullable<Json>;
		queued_by_admin: string | null;
		recipient_email: string;
		scheduled_for: string;
		sent_at: string | null;
		sent_by_admin: string | null;
		skipped_at: string | null;
		status: string;
		step: string;
		trigger_mode: string;
		trigger_source: string;
		updated_at: string;
		user_id: string | null;
		variant: string;
	};
	scheduled_sms_messages: {
		calendar_event_id: string | null;
		calendar_source_id: string | null;
		cancelled_at: string | null;
		created_at: string | null;
		event_details: Json | null;
		event_end: string | null;
		event_start: string | null;
		event_title: string | null;
		generated_via: string | null;
		generation_cost_usd: number | null;
		id: string;
		last_error: string | null;
		llm_model: string | null;
		max_send_attempts: number | null;
		message_content: string;
		message_type: string;
		scheduled_for: string;
		send_attempts: number | null;
		sent_at: string | null;
		sms_message_id: string | null;
		status: string;
		timezone: string;
		twilio_sid: string | null;
		updated_at: string | null;
		user_id: string;
	};
	security_event_daily_rollups: {
		category: string;
		event_count: number;
		event_type: string;
		first_seen_at: string | null;
		id: string;
		last_seen_at: string | null;
		max_risk_score: number | null;
		outcome: string;
		rollup_date: string;
		severity: string;
		unique_actor_user_count: number;
		unique_external_agent_caller_count: number;
		updated_at: string;
	};
	security_events: {
		actor_type: string;
		actor_user_id: string | null;
		category: string;
		created_at: string;
		event_type: string;
		external_agent_caller_id: string | null;
		id: string;
		ip_address: unknown;
		metadata: NonNullable<Json>;
		outcome: string;
		reason: string | null;
		request_id: string | null;
		risk_score: number | null;
		session_id: string | null;
		severity: string;
		target_id: string | null;
		target_type: string | null;
		user_agent: string | null;
	};
	security_logs: {
		content: string;
		created_at: string;
		event_type: string;
		id: string;
		ip_address: string | null;
		llm_validation: Json | null;
		metadata: Json | null;
		regex_patterns: Json | null;
		user_agent: string | null;
		user_id: string;
		was_blocked: boolean;
	};
	sms_alert_history: {
		alert_type: string;
		id: string;
		metadata: Json | null;
		metric_value: number;
		notification_error: string | null;
		notification_sent: boolean;
		resolved_at: string | null;
		severity: string;
		threshold_value: number;
		triggered_at: string;
	};
	sms_alert_thresholds: {
		alert_type: string;
		cooldown_minutes: number;
		created_at: string;
		id: string;
		is_enabled: boolean;
		last_triggered_at: string | null;
		notification_channels: string[];
		severity: string;
		threshold_value: number;
		updated_at: string;
	};
	sms_messages: {
		attempt_count: number | null;
		created_at: string | null;
		delivered_at: string | null;
		id: string;
		max_attempts: number | null;
		message_content: string;
		metadata: Json | null;
		next_retry_at: string | null;
		notification_delivery_id: string | null;
		phone_number: string;
		priority: string;
		project_id: string | null;
		queue_job_id: string | null;
		scheduled_for: string | null;
		sent_at: string | null;
		status: string;
		task_id: string | null;
		template_id: string | null;
		template_vars: Json | null;
		twilio_error_code: number | null;
		twilio_error_message: string | null;
		twilio_sid: string | null;
		twilio_status: string | null;
		updated_at: string | null;
		user_id: string;
	};
	sms_metrics: {
		created_at: string;
		id: string;
		metadata: Json | null;
		metric_date: string;
		metric_hour: number | null;
		metric_type: string;
		metric_value: number;
		updated_at: string;
		user_id: string;
	};
	sms_templates: {
		created_at: string | null;
		created_by: string | null;
		description: string | null;
		id: string;
		is_active: boolean | null;
		last_used_at: string | null;
		max_length: number | null;
		message_template: string;
		name: string;
		required_vars: Json | null;
		template_key: string;
		template_vars: Json | null;
		updated_at: string | null;
		usage_count: number | null;
	};
	subscription_plans: {
		billing_interval: string | null;
		created_at: string;
		currency: string | null;
		description: string | null;
		features: Json | null;
		id: string;
		interval_count: number | null;
		is_active: boolean | null;
		name: string;
		price_cents: number;
		stripe_price_id: string;
		updated_at: string;
	};
	system_metrics: {
		id: string;
		metric_description: string | null;
		metric_name: string;
		metric_unit: string | null;
		metric_value: number;
		recorded_at: string | null;
	};
	task_calendar_events: {
		attendees: Json | null;
		calendar_event_id: string;
		calendar_id: string;
		calendar_source_id: string | null;
		created_at: string | null;
		event_end: string | null;
		event_link: string | null;
		event_start: string | null;
		event_title: string | null;
		exception_type: string | null;
		id: string;
		is_exception: boolean | null;
		is_master_event: boolean | null;
		last_synced_at: string | null;
		organizer_display_name: string | null;
		organizer_email: string | null;
		organizer_self: boolean | null;
		original_start_time: string | null;
		project_calendar_id: string | null;
		recurrence_instance_date: string | null;
		recurrence_master_id: string | null;
		recurrence_rule: string | null;
		series_update_scope: string | null;
		sync_error: string | null;
		sync_source: string | null;
		sync_status: string;
		sync_version: number | null;
		task_id: string;
		updated_at: string | null;
		user_id: string;
	};
	tasks: {
		completed_at: string | null;
		created_at: string;
		deleted_at: string | null;
		dependencies: string[] | null;
		description: string | null;
		details: string | null;
		duration_minutes: number | null;
		id: string;
		outdated: boolean | null;
		parent_task_id: string | null;
		priority: string;
		project_id: string | null;
		recurrence_end_source: string | null;
		recurrence_ends: string | null;
		recurrence_pattern: string | null;
		source: string | null;
		source_calendar_event_id: string | null;
		source_calendar_source_id: string | null;
		start_date: string | null;
		status: string;
		task_steps: string | null;
		task_type: string;
		title: string;
		updated_at: string;
		user_id: string;
	};
	time_blocks: {
		ai_suggestions: Json | null;
		block_type: string;
		calendar_event_id: string | null;
		calendar_event_link: string | null;
		calendar_source_id: string | null;
		created_at: string;
		duration_minutes: number;
		end_time: string;
		id: string;
		last_synced_at: string | null;
		project_id: string | null;
		start_time: string;
		suggestions_generated_at: string | null;
		suggestions_model: string | null;
		suggestions_state: Json | null;
		suggestions_summary: string | null;
		sync_source: string | null;
		sync_status: string;
		timezone: string;
		updated_at: string;
		user_id: string;
	};
	timing_metrics: {
		clarification_ms: number | null;
		context_build_ms: number | null;
		context_type: string | null;
		created_at: string;
		first_event_at: string | null;
		first_response_at: string | null;
		id: string;
		message_length: number | null;
		message_received_at: string;
		metadata: NonNullable<Json>;
		plan_completed_at: string | null;
		plan_created_at: string | null;
		plan_creation_ms: number | null;
		plan_execution_ms: number | null;
		plan_execution_started_at: string | null;
		plan_status: string | null;
		plan_step_count: number | null;
		session_id: string | null;
		time_to_first_event_ms: number | null;
		time_to_first_response_ms: number | null;
		tool_selection_ms: number | null;
		turn_run_id: string | null;
		updated_at: string;
		user_id: string;
	};
	today_kept_suggestions: {
		created_at: string;
		kept_until: string;
		task_id: string;
		user_id: string;
	};
	today_waiting_items: {
		created_at: string;
		direction: string;
		id: string;
		item_key: string;
		last_seen_at: string;
		project_id: string | null;
		resolved_at: string | null;
		since: string | null;
		status: string;
		task_id: string | null;
		updated_at: string;
		user_id: string;
		what: string;
		who: string;
		who_kind: string;
	};
	trial_reminders: {
		created_at: string | null;
		id: string;
		reminder_type: string;
		sent_at: string | null;
		user_id: string;
	};
	user_activity_logs: {
		activity_data: Json | null;
		activity_type: string;
		created_at: string;
		id: string;
		ip_address: unknown;
		user_agent: string | null;
		user_id: string | null;
	};
	user_behavioral_profiles: {
		agent_instructions: string;
		analysis_version: number;
		computed_at: string;
		confidence: number;
		created_at: string;
		dimensions: NonNullable<Json>;
		id: string;
		next_analysis_trigger: NonNullable<Json>;
		onboarding_seed: Json | null;
		patterns: NonNullable<Json>;
		project_summary: NonNullable<Json>;
		session_count: number;
		updated_at: string;
		user_context: NonNullable<Json>;
		user_id: string;
	};
	user_brief_preferences: {
		created_at: string;
		day_of_week: number | null;
		frequency: string | null;
		id: string;
		is_active: boolean | null;
		time_of_day: string | null;
		updated_at: string;
		user_id: string;
	};
	user_buildos_agents: {
		agent_handle: string;
		created_at: string;
		default_policy: NonNullable<Json>;
		id: string;
		metadata: NonNullable<Json>;
		status: string;
		updated_at: string;
		user_id: string;
	};
	user_calendar_connections: {
		account_label: string;
		connected_at: string;
		created_at: string;
		deleted_at: string | null;
		display_name: string | null;
		email_address: string;
		id: string;
		last_used_at: string | null;
		last_verified_at: string | null;
		provider: string;
		provider_account_id: string;
		status: string;
		updated_at: string;
		user_id: string;
	};
	user_calendar_preferences: {
		created_at: string;
		default_task_duration_minutes: number | null;
		default_write_calendar_source_id: string | null;
		exclude_holidays: boolean | null;
		holiday_country_code: string | null;
		id: string;
		max_task_duration_minutes: number | null;
		min_task_duration_minutes: number | null;
		prefer_morning_for_important_tasks: boolean | null;
		show_events: boolean;
		show_task_due: boolean;
		show_task_scheduled: boolean;
		show_task_start: boolean;
		updated_at: string;
		user_id: string;
		work_end_time: string | null;
		work_start_time: string | null;
		working_days: number[] | null;
	};
	user_calendar_sources: {
		access_role: string;
		analysis_enabled: boolean;
		availability_enabled: boolean;
		background_color: string | null;
		color_id: string | null;
		connection_id: string;
		created_at: string;
		deleted_at: string | null;
		description: string | null;
		foreground_color: string | null;
		id: string;
		is_hidden: boolean;
		is_primary: boolean;
		is_selected_in_google: boolean;
		last_discovered_at: string;
		last_seen_at: string;
		provider_calendar_id: string;
		provider_deleted_at: string | null;
		read_enabled: boolean;
		summary: string;
		summary_override: string | null;
		sync_enabled: boolean;
		timezone: string | null;
		updated_at: string;
		user_id: string;
	};
	user_calendar_tokens: {
		access_token: string;
		created_at: string | null;
		expiry_date: number | null;
		google_email: string | null;
		google_user_id: string | null;
		id: string;
		refresh_token: string | null;
		scope: string | null;
		token_type: string | null;
		updated_at: string | null;
		user_id: string;
	};
	user_contact_access_audit: {
		access_type: string;
		actor_id: string | null;
		contact_id: string | null;
		context_type: string | null;
		created_at: string;
		id: string;
		metadata: NonNullable<Json>;
		reason: string | null;
		user_id: string;
	};
	user_contact_links: {
		actor_id: string | null;
		contact_id: string;
		created_at: string;
		created_by_actor_id: string | null;
		entity_id: string | null;
		entity_type: string | null;
		id: string;
		link_type: string;
		profile_document_id: string | null;
		profile_fragment_id: string | null;
		project_id: string | null;
		props: NonNullable<Json>;
		user_id: string;
	};
	user_contact_merge_candidates: {
		created_at: string;
		id: string;
		observation_id: string | null;
		primary_contact_id: string;
		reason: string;
		resolved_at: string | null;
		resolved_by_actor_id: string | null;
		score: number;
		secondary_contact_id: string;
		status: string;
		user_id: string;
	};
	user_contact_methods: {
		confidence: number;
		contact_id: string;
		created_at: string;
		deleted_at: string | null;
		id: string;
		is_primary: boolean;
		is_verified: boolean;
		label: string | null;
		method_type: string;
		sensitivity: string;
		updated_at: string;
		usage_scope: string;
		user_id: string;
		value_hash: string;
		value_normalized: string;
		value_raw: string;
		verification_source: string;
	};
	user_contact_observations: {
		confidence: number;
		created_at: string;
		id: string;
		idempotency_key: string;
		inference_flags: NonNullable<Json>;
		proposed_display_name: string | null;
		proposed_method_hash: string | null;
		proposed_method_normalized: string | null;
		proposed_method_type: string | null;
		proposed_method_value: string | null;
		relationship_label: string | null;
		resolved_at: string | null;
		resolved_contact_id: string | null;
		session_id: string | null;
		source_id: string | null;
		source_type: string;
		status: string;
		user_id: string;
	};
	user_contacts: {
		confidence: number;
		created_at: string;
		deleted_at: string | null;
		display_name: string;
		family_name: string | null;
		first_seen_at: string;
		first_seen_source: string;
		given_name: string | null;
		id: string;
		last_confirmed_at: string | null;
		last_seen_at: string;
		linked_actor_id: string | null;
		linked_user_id: string | null;
		merged_into_contact_id: string | null;
		nickname: string | null;
		normalized_name: string | null;
		notes: string | null;
		organization: string | null;
		profile_id: string | null;
		relationship_label: string | null;
		search_vector: unknown;
		sensitivity: string;
		status: string;
		title: string | null;
		updated_at: string;
		usage_scope: string;
		user_id: string;
	};
	user_context: {
		active_projects: string | null;
		background: string | null;
		blockers: string | null;
		collaboration_needs: string | null;
		communication_style: string | null;
		created_at: string;
		focus_areas: string | null;
		goals_overview: string | null;
		habits: string | null;
		help_priorities: string | null;
		id: string;
		input_challenges: string | null;
		input_help_focus: string | null;
		input_projects: string | null;
		input_work_style: string | null;
		last_parsed_input_challenges: string | null;
		last_parsed_input_help_focus: string | null;
		last_parsed_input_projects: string | null;
		last_parsed_input_work_style: string | null;
		onboarding_completed_at: string | null;
		onboarding_version: number | null;
		organization_method: string | null;
		preferred_work_hours: string | null;
		priorities: string | null;
		productivity_challenges: string | null;
		schedule_preferences: string | null;
		skill_gaps: string | null;
		tools: string | null;
		updated_at: string;
		user_id: string;
		work_style: string | null;
		workflows: string | null;
	};
	user_data_exports: {
		byte_size: number | null;
		completed_at: string | null;
		error_code: string | null;
		expires_at: string | null;
		id: string;
		part_count: number | null;
		requested_at: string;
		started_at: string | null;
		status: string;
		storage_path: string | null;
		user_id: string;
	};
	user_discounts: {
		applied_at: string | null;
		discount_code_id: string;
		expires_at: string | null;
		id: string;
		stripe_subscription_id: string | null;
		user_id: string;
	};
	user_email_connections: {
		account_label: string;
		connected_at: string;
		created_at: string;
		deleted_at: string | null;
		display_name: string | null;
		email_address: string;
		id: string;
		last_used_at: string | null;
		last_verified_at: string | null;
		provider: string;
		provider_account_id: string;
		read_enabled: boolean;
		status: string;
		updated_at: string;
		user_id: string;
	};
	user_notification_preferences: {
		batch_enabled: boolean;
		batch_interval_minutes: number | null;
		created_at: string;
		email_enabled: boolean;
		id: string;
		in_app_enabled: boolean;
		max_per_day: number | null;
		max_per_hour: number | null;
		priority: string;
		push_enabled: boolean;
		quiet_hours_enabled: boolean;
		quiet_hours_end: string | null;
		quiet_hours_start: string | null;
		should_email_daily_brief: boolean;
		should_sms_daily_brief: boolean;
		sms_enabled: boolean;
		updated_at: string;
		user_id: string;
	};
	user_notifications: {
		action_url: string | null;
		created_at: string | null;
		data: Json | null;
		delivery_id: string | null;
		dismissed_at: string | null;
		event_id: string | null;
		event_type: string | null;
		expires_at: string | null;
		id: string;
		message: string;
		priority: string | null;
		read_at: string | null;
		title: string;
		type: string;
		user_id: string;
	};
	user_profiles: {
		actor_id: string | null;
		created_at: string;
		doc_structure: NonNullable<Json>;
		extraction_enabled: boolean;
		id: string;
		safe_summary: string | null;
		summary: string | null;
		summary_updated_at: string | null;
		updated_at: string;
		user_id: string;
	};
	user_project_behavioral_profiles: {
		agent_instructions: string;
		computed_at: string;
		confidence: number;
		created_at: string;
		dimensions: NonNullable<Json>;
		id: string;
		patterns: NonNullable<Json>;
		project_id: string;
		session_count: number;
		updated_at: string;
		user_id: string;
	};
	user_sms_preferences: {
		created_at: string | null;
		daily_count_reset_at: string | null;
		daily_sms_count: number | null;
		daily_sms_limit: number | null;
		evening_recap_enabled: boolean | null;
		event_reminder_lead_time_minutes: number | null;
		event_reminders_enabled: boolean | null;
		id: string;
		morning_kickoff_enabled: boolean | null;
		morning_kickoff_time: string | null;
		opt_out_reason: string | null;
		opted_out: boolean | null;
		opted_out_at: string | null;
		phone_number: string | null;
		phone_verified: boolean | null;
		phone_verified_at: string | null;
		quiet_hours_end: string | null;
		quiet_hours_start: string | null;
		updated_at: string | null;
		urgent_alerts: boolean | null;
		user_id: string;
	};
	users: {
		accepts_agent_requests: boolean;
		access_restricted: boolean | null;
		access_restricted_at: string | null;
		bio: string | null;
		created_at: string;
		deletion_requested_at: string | null;
		deletion_scheduled_for: string | null;
		deletion_status: string | null;
		discoverability: string;
		email: string;
		id: string;
		is_admin: boolean;
		is_beta_user: boolean | null;
		last_visit: string | null;
		name: string | null;
		onboarding_completed_at: string | null;
		onboarding_intent: string | null;
		onboarding_project_id: string | null;
		onboarding_stakes: string | null;
		onboarding_step: number;
		onboarding_v2_skipped_calendar: boolean | null;
		onboarding_v2_skipped_sms: boolean | null;
		preferences: Json | null;
		productivity_challenges: Json | null;
		referrer: string | null;
		signup_source: string | null;
		stripe_customer_id: string | null;
		subscription_plan_id: string | null;
		subscription_status: string | null;
		timezone: string;
		trial_ends_at: string | null;
		updated_at: string;
		usage_archetype: string | null;
		username: string | null;
		utm_campaign: string | null;
		utm_medium: string | null;
		utm_source: string | null;
		voice_narration_enabled: boolean;
	};
	visitors: {
		created_at: string;
		id: number;
		ip_address: unknown;
		updated_at: string;
		user_agent: string | null;
		visitor_id: string;
	};
	voice_note_groups: {
		chat_session_id: string | null;
		created_at: string;
		deleted_at: string | null;
		id: string;
		linked_entity_id: string | null;
		linked_entity_type: string | null;
		metadata: NonNullable<Json>;
		status: string;
		updated_at: string;
		user_id: string;
	};
	voice_notes: {
		created_at: string;
		deleted_at: string | null;
		duration_seconds: number | null;
		file_size_bytes: number;
		group_id: string | null;
		id: string;
		linked_entity_id: string | null;
		linked_entity_type: string | null;
		metadata: NonNullable<Json>;
		mime_type: string;
		recorded_at: string | null;
		segment_index: number | null;
		storage_bucket: string;
		storage_path: string;
		transcript: string | null;
		transcription_error: string | null;
		transcription_model: string | null;
		transcription_status: string;
		updated_at: string;
		user_id: string;
	};
	web_page_evidence_chunks: {
		chunk_index: number;
		content: string;
		content_hash: string;
		created_at: string;
		end_offset: number;
		id: string;
		page_version_id: string;
		selector: string;
		start_offset: number;
	};
	web_page_versions: {
		bytes: number | null;
		canonical_url: string | null;
		content: string;
		content_format: string;
		content_hash: string;
		content_type: string | null;
		created_at: string;
		etag: string | null;
		excerpt: string | null;
		extraction_method: string;
		extraction_strategy: string | null;
		extraction_version: string;
		fetched_at: string;
		final_url: string;
		id: string;
		last_modified: string | null;
		meta: Json | null;
		parser: string | null;
		requested_url: string;
		status_code: number;
		structured_data: Json | null;
		title: string | null;
		version_number: number;
		web_page_visit_id: string;
	};
	web_page_visits: {
		bytes: number | null;
		canonical_url: string | null;
		content_hash: string | null;
		content_type: string | null;
		created_at: string;
		current_version_id: string | null;
		error_message: string | null;
		etag: string | null;
		excerpt: string | null;
		final_url: string;
		first_visited_at: string;
		id: string;
		last_fetch_ms: number | null;
		last_fetched_at: string;
		last_llm_model: string | null;
		last_llm_ms: number | null;
		last_modified: string | null;
		last_visited_at: string;
		llm_completion_tokens: number | null;
		llm_prompt_tokens: number | null;
		llm_total_tokens: number | null;
		markdown: string | null;
		meta: Json | null;
		normalized_url: string;
		status_code: number;
		structured_data: Json | null;
		title: string | null;
		updated_at: string;
		url: string;
		user_id: string | null;
		visit_count: number;
	};
	webhook_events: {
		attempts: number | null;
		created_at: string | null;
		error_message: string | null;
		event_id: string;
		event_type: string;
		id: string;
		payload: Json | null;
		processed_at: string | null;
		status: string;
	};
	welcome_email_sequences: {
		completed_at: string | null;
		created_at: string;
		email_1_sent_at: string | null;
		email_1_skipped_at: string | null;
		email_2_sent_at: string | null;
		email_2_skipped_at: string | null;
		email_3_sent_at: string | null;
		email_3_skipped_at: string | null;
		email_4_sent_at: string | null;
		email_4_skipped_at: string | null;
		email_5_sent_at: string | null;
		email_5_skipped_at: string | null;
		last_evaluated_at: string | null;
		sequence_version: string;
		signup_method: string;
		started_at: string;
		status: string;
		trigger_source: string;
		updated_at: string;
		user_id: string;
	};
	workspace_suggestions: {
		confidence: number | null;
		created_at: string;
		decided_at: string | null;
		id: string;
		item_key: string;
		items: NonNullable<Json>;
		kind: string;
		model: string | null;
		proposed_name: string | null;
		reason: string;
		result: Json | null;
		run_id: string | null;
		status: string;
		target_project_id: string | null;
		updated_at: string;
		user_id: string;
		workspace_project_id: string;
	};
};

export const tableNames = [
	'account_deletion_requests',
	'admin_analytics',
	'admin_users',
	'agent_call_bootstrap_links',
	'agent_call_sessions',
	'agent_call_tool_executions',
	'agent_chat_media_events',
	'agent_oauth_access_tokens',
	'agent_oauth_authorization_codes',
	'agent_oauth_clients',
	'agent_oauth_grants',
	'agent_oauth_refresh_tokens',
	'agent_operatives',
	'agent_permission_feature',
	'agent_permission_grants',
	'agent_permission_keys',
	'agent_permission_requests',
	'agent_permission_work',
	'agent_run_cost_entries',
	'agent_run_events',
	'agent_run_signals',
	'agent_runs',
	'agent_tool_executions',
	'agentic_chat_answer_comparison_candidates',
	'agentic_chat_answer_comparison_votes',
	'agentic_chat_answer_comparisons',
	'agentic_chat_context_snapshots',
	'agentic_chat_execution_observations',
	'agentic_chat_prepared_prompts',
	'agentic_chat_specialist_drafts',
	'agentic_chat_specialist_recommendations',
	'agentic_chat_specialist_versions',
	'auth_handoff_codes',
	'beta_event_attendance',
	'beta_events',
	'beta_feature_votes',
	'beta_feedback',
	'beta_members',
	'beta_signups',
	'billing_accounts',
	'billing_credit_ledger',
	'billing_ops_anomalies',
	'billing_ops_snapshots',
	'billing_state_transitions',
	'builder_follows',
	'builder_profile_activity_daily',
	'builder_profile_links',
	'builder_profile_projects',
	'builder_profile_stat_visitors',
	'builder_profile_stats_daily',
	'builder_profile_updates',
	'builder_profile_writing',
	'builder_profiles',
	'calendar_access_audit_events',
	'calendar_analyses',
	'calendar_analysis_events',
	'calendar_analysis_preferences',
	'calendar_connection_credentials',
	'calendar_event_orphan_receipts',
	'calendar_ingest_changes',
	'calendar_oauth_states',
	'calendar_project_suggestions',
	'calendar_webhook_channels',
	'chat_capture_checkpoints',
	'chat_compressions',
	'chat_context_cache',
	'chat_message_attachments',
	'chat_messages',
	'chat_operations',
	'chat_prompt_eval_assertions',
	'chat_prompt_eval_runs',
	'chat_prompt_snapshots',
	'chat_saved_texts',
	'chat_session_shares',
	'chat_sessions',
	'chat_sessions_projects',
	'chat_tool_executions',
	'chat_turn_checkpoints',
	'chat_turn_document_read_batches',
	'chat_turn_effects',
	'chat_turn_events',
	'chat_turn_input_artifacts',
	'chat_turn_recovery_failures',
	'chat_turn_runs',
	'chat_turn_signals',
	'chat_turn_specialist_selection_shadows',
	'chat_turn_specialist_snapshots',
	'chat_turn_stream_state',
	'chat_turn_workflow_dispatches',
	'chat_turn_workflow_runs',
	'chat_turn_workflow_steps',
	'company_directory',
	'company_directory_loads',
	'company_lookup_cache',
	'consolidation_merges',
	'consolidation_questions',
	'consolidation_runs',
	'cron_logs',
	'customer_subscriptions',
	'cycle_runs',
	'cycle_triggers',
	'cycles',
	'daily_briefs',
	'discount_codes',
	'domain_research_queue',
	'draft_tasks',
	'email_access_audit_events',
	'email_attachments',
	'email_campaign_recipients',
	'email_campaigns',
	'email_capability_grants',
	'email_connection_credentials',
	'email_logs',
	'email_oauth_states',
	'email_project_profile_versions',
	'email_project_profiles',
	'email_project_rules',
	'email_project_update_runs',
	'email_project_updates',
	'email_recipients',
	'email_relevance_adjudications',
	'email_relevance_message_observations',
	'email_relevance_project_candidates',
	'email_relevance_review_samples',
	'email_relevance_scan_connections',
	'email_relevance_scan_projects',
	'email_relevance_scan_reservations',
	'email_relevance_scan_runs',
	'email_scan_checks',
	'email_sequence_copy_overrides',
	'email_sequence_enrollments',
	'email_sequence_events',
	'email_sequence_steps',
	'email_sequences',
	'email_suppressions',
	'email_tracking_events',
	'emails',
	'error_logs',
	'external_agent_callers',
	'external_agent_project_permissions',
	'failed_payments',
	'feature_flags',
	'feedback',
	'feedback_rate_limit',
	'freshness_concerns',
	'freshness_flags',
	'freshness_radar_signals',
	'freshness_scans',
	'freshness_track_scores',
	'google_agent_grants',
	'google_agent_oauth_states',
	'homework_run_events',
	'homework_run_iterations',
	'homework_runs',
	'inbox_items',
	'invoices',
	'knowledge_account_absences',
	'knowledge_company_lookups',
	'knowledge_entities',
	'knowledge_entity_keys',
	'knowledge_fact_sources',
	'knowledge_facts',
	'knowledge_kinds',
	'knowledge_mention_reads',
	'knowledge_mentions',
	'knowledge_merge_candidates',
	'knowledge_merge_history',
	'knowledge_merge_undo',
	'knowledge_name_mentions',
	'knowledge_predicates',
	'knowledge_record_links',
	'knowledge_research_hints',
	'knowledge_run_targets',
	'knowledge_runs',
	'knowledge_share_events',
	'knowledge_shares',
	'knowledge_sources',
	'knowledge_tidy_batches',
	'legacy_entity_mappings',
	'legal_acceptance_intents',
	'legal_acceptances',
	'link_filer_projects',
	'link_filing_decisions',
	'llm_call_incidents',
	'llm_usage_logs',
	'llm_usage_summary',
	'migration_log',
	'migration_platform_lock',
	'native_search_cache',
	'notification_deliveries',
	'notification_events',
	'notification_logs',
	'notification_subscriptions',
	'notification_tracking_links',
	'onto_actors',
	'onto_artifact_versions',
	'onto_artifacts',
	'onto_asset_links',
	'onto_asset_pages',
	'onto_assets',
	'onto_assignments',
	'onto_braindumps',
	'onto_comment_mentions',
	'onto_comment_read_states',
	'onto_comments',
	'onto_document_proposals',
	'onto_document_rows',
	'onto_document_share_people',
	'onto_document_share_requests',
	'onto_document_shares',
	'onto_document_versions',
	'onto_documents',
	'onto_edges',
	'onto_embeddings',
	'onto_event_sync',
	'onto_events',
	'onto_facet_definitions',
	'onto_facet_values',
	'onto_goals',
	'onto_insights',
	'onto_metric_points',
	'onto_metrics',
	'onto_milestones',
	'onto_organize_batches',
	'onto_permissions',
	'onto_plans',
	'onto_project_fold_manifests',
	'onto_project_icon_candidates',
	'onto_project_icon_generations',
	'onto_project_invite_links',
	'onto_project_invites',
	'onto_project_logs',
	'onto_project_member_visits',
	'onto_project_members',
	'onto_project_structure_history',
	'onto_projects',
	'onto_public_page_review_attempts',
	'onto_public_page_slug_history',
	'onto_public_page_views',
	'onto_public_pages',
	'onto_requirements',
	'onto_risks',
	'onto_signals',
	'onto_sources',
	'onto_task_assignees',
	'onto_task_entities',
	'onto_task_entity_state',
	'onto_tasks',
	'ontology_brief_entities',
	'ontology_daily_briefs',
	'ontology_project_briefs',
	'payment_methods',
	'people_requests',
	'phase_tasks',
	'phases',
	'privacy_purge_failures',
	'profile_access_audit',
	'profile_document_embeddings',
	'profile_document_sources',
	'profile_document_versions',
	'profile_documents',
	'profile_fragments',
	'project_access_events',
	'project_agent_settings',
	'project_audit_suggestions',
	'project_audit_trigger_evaluations',
	'project_audits',
	'project_brief_templates',
	'project_calendars',
	'project_context_snapshot',
	'project_context_snapshot_metrics',
	'project_daily_briefs',
	'project_drafts',
	'project_loop_runs',
	'project_nest_settings',
	'project_notification_batches',
	'project_questions',
	'project_review_signals',
	'project_suggestions',
	'project_synthesis',
	'projects',
	'projects_history',
	'push_subscriptions',
	'queue_jobs',
	'recurring_task_instances',
	'recurring_task_migration_log',
	'retargeting_founder_pilot_members',
	'retargeting_founder_pilot_sends',
	'scheduled_sms_messages',
	'security_event_daily_rollups',
	'security_events',
	'security_logs',
	'sms_alert_history',
	'sms_alert_thresholds',
	'sms_messages',
	'sms_metrics',
	'sms_templates',
	'subscription_plans',
	'system_metrics',
	'task_calendar_events',
	'tasks',
	'time_blocks',
	'timing_metrics',
	'today_kept_suggestions',
	'today_waiting_items',
	'trial_reminders',
	'user_activity_logs',
	'user_behavioral_profiles',
	'user_brief_preferences',
	'user_buildos_agents',
	'user_calendar_connections',
	'user_calendar_preferences',
	'user_calendar_sources',
	'user_calendar_tokens',
	'user_contact_access_audit',
	'user_contact_links',
	'user_contact_merge_candidates',
	'user_contact_methods',
	'user_contact_observations',
	'user_contacts',
	'user_context',
	'user_data_exports',
	'user_discounts',
	'user_email_connections',
	'user_notification_preferences',
	'user_notifications',
	'user_profiles',
	'user_project_behavioral_profiles',
	'user_sms_preferences',
	'users',
	'visitors',
	'voice_note_groups',
	'voice_notes',
	'web_page_evidence_chunks',
	'web_page_versions',
	'web_page_visits',
	'webhook_events',
	'welcome_email_sequences',
	'workspace_suggestions'
] as const;
