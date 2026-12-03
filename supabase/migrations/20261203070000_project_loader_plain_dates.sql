-- supabase/migrations/20261203070000_project_loader_plain_dates.sql
--
-- The project page loader returns each task's plain dates (due_date,
-- start_date) and buckets Overdue / Scheduled by the viewer's day: a plain due
-- date is overdue once that day ends in the viewer's timezone (users.timezone),
-- not at the setter's 11:59 PM. The client's getProjectTaskBoardBucket uses the
-- same rule with the browser's zone, so counts and lists agree.

-- Whether a due date has passed for a viewer in p_zone (UTC when unusable).
CREATE OR REPLACE FUNCTION public.onto_is_past_due(
	p_due_at timestamptz,
	p_due_date date,
	p_as_of timestamptz,
	p_zone text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
BEGIN
	IF p_due_date IS NOT NULL THEN
		BEGIN
			RETURN ((p_due_date + 1)::timestamp AT TIME ZONE coalesce(nullif(btrim(p_zone), ''), 'UTC')) <= p_as_of;
		EXCEPTION WHEN invalid_parameter_value THEN
			RETURN ((p_due_date + 1)::timestamp AT TIME ZONE 'UTC') <= p_as_of;
		END;
	END IF;
	RETURN p_due_at IS NOT NULL AND p_due_at < p_as_of;
END;
$$;

-- Whether a task's start is still ahead for a viewer in p_zone.
CREATE OR REPLACE FUNCTION public.onto_is_start_ahead(
	p_start_at timestamptz,
	p_start_date date,
	p_as_of timestamptz,
	p_zone text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
BEGIN
	IF p_start_date IS NOT NULL THEN
		BEGIN
			RETURN (p_start_date::timestamp AT TIME ZONE coalesce(nullif(btrim(p_zone), ''), 'UTC')) > p_as_of;
		EXCEPTION WHEN invalid_parameter_value THEN
			RETURN (p_start_date::timestamp AT TIME ZONE 'UTC') > p_as_of;
		END;
	END IF;
	RETURN p_start_at IS NOT NULL AND p_start_at >= p_as_of;
END;
$$;

GRANT EXECUTE ON FUNCTION public.onto_is_past_due(timestamptz, date, timestamptz, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.onto_is_start_ahead(timestamptz, date, timestamptz, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_project_full_v2_initial(p_project_id uuid, p_actor_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
	v_user_id uuid;
	v_viewer_tz text;
	v_actor_id uuid;
	v_project jsonb;
	v_result jsonb;
	v_task_payload jsonb;
	v_task_as_of timestamptz := statement_timestamp();
	v_task_limit integer := 20;
BEGIN
	v_user_id := auth.uid();
	SELECT u.timezone INTO v_viewer_tz FROM public.users u WHERE u.id = v_user_id;

	IF auth.role() = 'service_role' THEN
		v_actor_id := p_actor_id;
		IF NOT public.actor_has_project_member_access(p_actor_id, p_project_id, 'read') THEN
			RETURN NULL;
		END IF;
	ELSIF v_user_id IS NOT NULL THEN
		v_actor_id := public.ensure_actor_for_user(v_user_id);

		IF NOT (
			public.is_admin()
			OR public.actor_has_project_member_access(v_actor_id, p_project_id, 'read')
		) THEN
			RETURN NULL;
		END IF;
	ELSE
		RETURN NULL;
	END IF;

	SELECT to_jsonb(p)
	INTO v_project
	FROM (
		SELECT
			p.archived_at,
			p.created_at,
			p.created_by,
			p.deleted_at,
			p.description,
			p.doc_structure,
			p.end_at,
			p.facet_context,
			p.facet_scale,
			p.facet_stage,
			p.icon_concept,
			p.icon_generated_at,
			p.icon_generation_prompt,
			p.icon_generation_source,
			p.icon_svg,
			p.id,
			p.is_public,
			p.name,
			p.next_step_long,
			p.next_step_short,
			p.next_step_source,
			p.next_step_updated_at,
			p.org_id,
			p.props,
			p.start_at,
			p.state_key,
			p.type_key,
			p.updated_at
		FROM public.onto_projects p
		WHERE p.id = p_project_id
			AND p.deleted_at IS NULL
	) p;

	IF v_project IS NULL THEN
		RETURN NULL;
	END IF;

	WITH classified_tasks AS MATERIALIZED (
		SELECT
			t.archived_at,
			t.completed_at,
			t.created_at,
			t.created_by,
			t.deleted_at,
			t.description,
			t.due_at,
			t.due_date,
			t.facet_scale,
			t.id,
			t.priority,
			t.project_id,
			t.props,
			t.start_at,
			t.start_date,
			t.state_key,
			t.title,
			t.type_key,
			t.updated_at,
			CASE
				WHEN t.state_key = 'done' THEN 'done'
				-- A plain due date is overdue once its day ends on the viewer's
				-- clock; a clock time once it passes. Mirrors
				-- getProjectTaskBoardBucket in apps/web/src/lib/utils/project-task-board.ts.
				WHEN public.onto_is_past_due(t.due_at, t.due_date, v_task_as_of, v_viewer_tz) THEN 'overdue'
				WHEN t.state_key = 'todo' AND (
					t.due_at IS NOT NULL
					OR t.due_date IS NOT NULL
					OR public.onto_is_start_ahead(t.start_at, t.start_date, v_task_as_of, v_viewer_tz)
				) THEN 'scheduled'
				WHEN t.state_key = 'in_progress' THEN 'in_progress'
				WHEN t.state_key = 'blocked' THEN 'blocked'
				ELSE 'backlog'
			END AS task_bucket
		FROM public.onto_tasks t
		WHERE t.project_id = p_project_id
			AND t.deleted_at IS NULL
	),
	ranked_tasks AS MATERIALIZED (
		SELECT
			ct.*,
			row_number() OVER (
				PARTITION BY ct.task_bucket
				ORDER BY
					COALESCE(ct.priority, 5) ASC,
					CASE WHEN ct.task_bucket = 'done' THEN ct.completed_at END DESC NULLS LAST,
					CASE WHEN ct.task_bucket <> 'done' THEN ct.due_at END ASC NULLS LAST,
					CASE WHEN ct.task_bucket <> 'done' THEN ct.start_at END ASC NULLS LAST,
					ct.updated_at DESC,
					ct.id ASC
			) AS bucket_rank
		FROM classified_tasks ct
	),
	selected_tasks AS MATERIALIZED (
		SELECT *
		FROM ranked_tasks
		WHERE bucket_rank <= v_task_limit
	),
	bucket_counts AS (
		SELECT
			count(*) FILTER (WHERE task_bucket = 'backlog') AS backlog_total,
			count(*) FILTER (WHERE task_bucket = 'in_progress') AS in_progress_total,
			count(*) FILTER (WHERE task_bucket = 'scheduled') AS scheduled_total,
			count(*) FILTER (WHERE task_bucket = 'overdue') AS overdue_total,
			count(*) FILTER (WHERE task_bucket = 'blocked') AS blocked_total,
			count(*) FILTER (WHERE task_bucket = 'done') AS done_total,
			count(*) AS all_total
		FROM classified_tasks
	),
	pulse_tasks AS MATERIALIZED (
		SELECT
			ct.*,
			CASE
				WHEN COALESCE(ct.due_at, ct.start_at) < v_task_as_of THEN 0
				ELSE 1
			END AS pulse_group,
			COALESCE(ct.due_at, ct.start_at) AS pulse_at
		FROM classified_tasks ct
		WHERE ct.state_key <> 'done'
			AND COALESCE(ct.due_at, ct.start_at) IS NOT NULL
		ORDER BY
			pulse_group ASC,
			pulse_at ASC,
			ct.id ASC
		LIMIT 6
	)
	SELECT jsonb_build_object(
		'tasks', COALESCE((
			SELECT jsonb_agg(
				to_jsonb(st) - 'task_bucket' - 'bucket_rank'
				ORDER BY
					CASE st.task_bucket
						WHEN 'backlog' THEN 1
						WHEN 'in_progress' THEN 2
						WHEN 'scheduled' THEN 3
						WHEN 'overdue' THEN 4
						WHEN 'blocked' THEN 5
						WHEN 'done' THEN 6
						ELSE 7
					END,
					st.bucket_rank
			)
			FROM selected_tasks st
		), '[]'::jsonb),
		'tasks_coverage', (
			SELECT jsonb_build_object(
				'scope', 'initial-board',
				'as_of', v_task_as_of,
				'complete',
					bc.backlog_total <= v_task_limit
					AND bc.in_progress_total <= v_task_limit
					AND bc.scheduled_total <= v_task_limit
					AND bc.overdue_total <= v_task_limit
					AND bc.blocked_total <= v_task_limit
					AND bc.done_total <= v_task_limit,
				'returned',
					LEAST(bc.backlog_total, v_task_limit)
					+ LEAST(bc.in_progress_total, v_task_limit)
					+ LEAST(bc.scheduled_total, v_task_limit)
					+ LEAST(bc.overdue_total, v_task_limit)
					+ LEAST(bc.blocked_total, v_task_limit)
					+ LEAST(bc.done_total, v_task_limit),
				'total', bc.all_total,
				'limit_per_bucket', v_task_limit,
				'buckets', jsonb_build_object(
					'backlog', jsonb_build_object(
						'returned', LEAST(bc.backlog_total, v_task_limit),
						'total', bc.backlog_total,
						'complete', bc.backlog_total <= v_task_limit
					),
					'in_progress', jsonb_build_object(
						'returned', LEAST(bc.in_progress_total, v_task_limit),
						'total', bc.in_progress_total,
						'complete', bc.in_progress_total <= v_task_limit
					),
					'scheduled', jsonb_build_object(
						'returned', LEAST(bc.scheduled_total, v_task_limit),
						'total', bc.scheduled_total,
						'complete', bc.scheduled_total <= v_task_limit
					),
					'overdue', jsonb_build_object(
						'returned', LEAST(bc.overdue_total, v_task_limit),
						'total', bc.overdue_total,
						'complete', bc.overdue_total <= v_task_limit
					),
					'blocked', jsonb_build_object(
						'returned', LEAST(bc.blocked_total, v_task_limit),
						'total', bc.blocked_total,
						'complete', bc.blocked_total <= v_task_limit
					),
					'done', jsonb_build_object(
						'returned', LEAST(bc.done_total, v_task_limit),
						'total', bc.done_total,
						'complete', bc.done_total <= v_task_limit
					)
				)
			)
			FROM bucket_counts bc
		),
		'pulse_tasks', COALESCE((
			SELECT jsonb_agg(
				to_jsonb(pt) - 'task_bucket' - 'pulse_group' - 'pulse_at'
				ORDER BY pt.pulse_group, pt.pulse_at, pt.id
			)
			FROM pulse_tasks pt
		), '[]'::jsonb),
		'task_assignees', COALESCE((
			SELECT jsonb_object_agg(task_id::text, assignees)
			FROM (
				SELECT
					ta.task_id,
					jsonb_agg(
						jsonb_build_object(
							'actor_id', a.id,
							'user_id', a.user_id,
							'name', a.name,
							-- Emails stay with the person and the project owner (Tasker 158).
							'email', CASE
								WHEN a.id = v_actor_id
									OR EXISTS (
										SELECT 1 FROM public.onto_projects op
										WHERE op.id = p_project_id AND op.created_by = v_actor_id
									)
								THEN a.email
							END,
							'assigned_at', ta.created_at
						)
						ORDER BY ta.created_at ASC
					) AS assignees
				FROM public.onto_task_assignees ta
				JOIN public.onto_actors a ON a.id = ta.assignee_actor_id
				WHERE ta.project_id = p_project_id
					AND ta.task_id IN (SELECT id FROM selected_tasks)
				GROUP BY ta.task_id
			) grouped
		), '{}'::jsonb),
		'task_last_changed_by', COALESCE((
			WITH latest_logs AS (
				SELECT DISTINCT ON (l.entity_id)
					l.entity_id,
					l.changed_by_actor_id,
					l.changed_by
				FROM public.onto_project_logs l
				WHERE l.project_id = p_project_id
					AND l.entity_type = 'task'
					AND l.action IN ('created', 'updated')
					AND l.entity_id IN (SELECT id FROM selected_tasks)
				ORDER BY l.entity_id, l.created_at DESC
			),
			resolved AS (
				SELECT
					ll.entity_id,
					COALESCE(
						ll.changed_by_actor_id,
						(
							SELECT a.id
							FROM public.onto_actors a
							WHERE ll.changed_by IS NOT NULL
								AND a.user_id = ll.changed_by
							LIMIT 1
						)
					) AS actor_id
				FROM latest_logs ll
			)
			SELECT jsonb_object_agg(entity_id::text, actor_id)
			FROM resolved
			WHERE actor_id IS NOT NULL
		), '{}'::jsonb)
	)
	INTO v_task_payload;

	SELECT jsonb_build_object(
		'project', v_project,
		'current_actor_id', v_actor_id,
		'goals', COALESCE((
			SELECT jsonb_agg(to_jsonb(g) - 'created_at' ORDER BY g.created_at)
			FROM (
				SELECT
					g.created_at,
					g.description,
					g.goal,
					g.id,
					g.name,
					g.state_key,
					g.target_date
				FROM public.onto_goals g
				WHERE g.project_id = p_project_id
					AND g.deleted_at IS NULL
			) g
		), '[]'::jsonb),
		'plans', COALESCE((
			SELECT jsonb_agg(to_jsonb(pl) - 'created_at' ORDER BY pl.created_at)
			FROM (
				SELECT
					pl.created_at,
					pl.description,
					pl.id,
					pl.name,
					pl.state_key
				FROM public.onto_plans pl
				WHERE pl.project_id = p_project_id
					AND pl.deleted_at IS NULL
			) pl
		), '[]'::jsonb),
		'tasks', v_task_payload->'tasks',
		'tasks_coverage', v_task_payload->'tasks_coverage',
		'pulse_tasks', v_task_payload->'pulse_tasks',
		'documents', COALESCE((
			SELECT jsonb_agg(to_jsonb(d) ORDER BY d.created_at)
			FROM (
				SELECT
					d.content IS NOT NULL AND length(btrim(d.content)) > 0 AS has_content,
					d.created_at,
					d.description,
					d.id,
					d.state_key,
					d.title,
					d.type_key,
					d.updated_at
				FROM public.onto_documents d
				WHERE d.project_id = p_project_id
					AND d.deleted_at IS NULL
			) d
		), '[]'::jsonb),
		'milestones', COALESCE((
			SELECT jsonb_agg(
				to_jsonb(m) - 'created_at'
				ORDER BY m.due_at NULLS LAST, m.created_at
			)
			FROM (
				SELECT
					m.created_at,
					m.due_at,
					m.id,
					m.state_key,
					m.title
				FROM public.onto_milestones m
				WHERE m.project_id = p_project_id
					AND m.deleted_at IS NULL
			) m
		), '[]'::jsonb),
		'risks', COALESCE((
			SELECT jsonb_agg(to_jsonb(rk) - 'created_at' ORDER BY rk.created_at)
			FROM (
				SELECT
					rk.content,
					rk.created_at,
					rk.id,
					rk.state_key,
					rk.title
				FROM public.onto_risks rk
				WHERE rk.project_id = p_project_id
					AND rk.deleted_at IS NULL
			) rk
		), '[]'::jsonb),
		'context_document', (
			SELECT to_jsonb(d)
			FROM (
				SELECT
					d.content IS NOT NULL AND length(btrim(d.content)) > 0 AS has_content,
					d.created_at,
					d.description,
					d.id,
					d.state_key,
					d.title,
					d.type_key,
					d.updated_at
				FROM public.onto_documents d
				WHERE d.project_id = p_project_id
					AND d.type_key = 'document.context.project'
					AND d.deleted_at IS NULL
				ORDER BY
					CASE
						WHEN d.props->>'origin' = 'start_here_template' THEN 0
						WHEN btrim(coalesce(d.title, '')) ~* '^start\s+here\y' THEN 1
						WHEN btrim(coalesce(d.content, '')) ~* '^#\s+start\s+here\y' THEN 2
						ELSE 3
					END,
					COALESCE(d.updated_at, d.created_at) DESC
				LIMIT 1
			) d
		),
		'goal_milestone_edges', COALESCE((
			SELECT jsonb_agg(jsonb_build_object(
				'src_id', e.src_id,
				'dst_id', e.dst_id,
				'created_at', e.created_at
			))
			FROM public.onto_edges e
			JOIN public.onto_goals g
				ON g.id = e.src_id
				AND g.project_id = p_project_id
				AND g.deleted_at IS NULL
			JOIN public.onto_milestones m
				ON m.id = e.dst_id
				AND m.project_id = p_project_id
				AND m.deleted_at IS NULL
			WHERE e.src_kind = 'goal'
				AND e.dst_kind = 'milestone'
				AND e.rel = 'has_milestone'
		), '[]'::jsonb),
		'task_assignees', v_task_payload->'task_assignees',
		'task_last_changed_by', v_task_payload->'task_last_changed_by'
	)
	INTO v_result;

	RETURN v_result;
END;
$function$;
