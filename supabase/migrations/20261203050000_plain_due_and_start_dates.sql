-- supabase/migrations/20261203050000_plain_due_and_start_dates.sql
--
-- Plain dates for tasks and milestones.
--
-- A due or start date picked without a time ("Dec 2") is a calendar day, not
-- an instant. Until now it was stored only as an instant at the edge of that
-- day in the setter's timezone (due 23:59:59, start 00:00:00), so a teammate
-- in another zone read a different day. These columns hold the day itself:
--
--   onto_tasks.due_date, onto_tasks.start_date, onto_milestones.due_date
--
-- NULL means no plain date: either no date at all, or a real clock time in
-- due_at/start_at. The instants stay filled in as before (sorting, calendar,
-- older readers). A trigger keeps the date columns in step with the instants
-- for every writer:
--   * A writer that sends the plain date (task RPCs, with the key in the
--     payload) is taken at its word.
--   * Otherwise a due instant that reads 23:59:59 at some real UTC offset is a
--     plain due date (a clock time never has a :59 second); a start instant is a
--     plain start date when it is midnight UTC (legacy rows) or midnight in the
--     acting user's timezone (or, for server writes, the task creator's).
-- Backfill applies the same rules to existing rows (plus the pre-2026-09-03
-- midnight-UTC due dates), with user triggers off so updated_at and the
-- search/embedding pipelines are untouched.

-- The backfill briefly locks both tables; give up rather than queue behind live writes.
SET lock_timeout = '5s';

ALTER TABLE public.onto_tasks
	ADD COLUMN IF NOT EXISTS due_date date,
	ADD COLUMN IF NOT EXISTS start_date date;

ALTER TABLE public.onto_milestones
	ADD COLUMN IF NOT EXISTS due_date date;

COMMENT ON COLUMN public.onto_tasks.due_date IS
	'Plain due date (no time): the day everyone sees. NULL when there is no due date or due_at is a real clock time.';
COMMENT ON COLUMN public.onto_tasks.start_date IS
	'Plain start date (no time). NULL when there is no start or start_at is a real clock time.';
COMMENT ON COLUMN public.onto_milestones.due_date IS
	'Plain due date (no time). NULL when there is no due date or due_at is a real clock time.';

-- The calendar day of an instant that reads 23:59:59 at a real UTC offset
-- (-10:00 to +13:00 in 15-minute steps; where two readings are a day apart the
-- inhabited one wins). Mirrors endOfDayCalendarDate in
-- packages/shared-agent-ops/src/dates/civil-date.ts.
CREATE OR REPLACE FUNCTION public.onto_plain_due_date(p_due timestamptz)
RETURNS date
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
DECLARE
	v_epoch numeric;
	v_time_of_day numeric;
	v_offset numeric;
BEGIN
	IF p_due IS NULL THEN
		RETURN NULL;
	END IF;
	v_epoch := extract(epoch FROM p_due);
	IF v_epoch <> trunc(v_epoch) THEN
		RETURN NULL;
	END IF;
	v_time_of_day := mod(mod(v_epoch, 86400) + 86400, 86400);
	v_offset := mod(86399 - v_time_of_day + 86400, 86400);
	IF mod(v_offset, 900) <> 0 THEN
		RETURN NULL;
	END IF;
	IF v_offset > 13 * 3600 THEN
		v_offset := v_offset - 86400;
	END IF;
	IF v_offset < -10 * 3600 THEN
		RETURN NULL;
	END IF;
	RETURN (to_timestamp(v_epoch + v_offset) AT TIME ZONE 'UTC')::date;
END;
$$;

-- The calendar day of a start instant that is midnight UTC (legacy rows) or
-- midnight in p_zone. NULL for a clock time or an unusable zone.
CREATE OR REPLACE FUNCTION public.onto_plain_start_date(p_start timestamptz, p_zone text)
RETURNS date
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
BEGIN
	IF p_start IS NULL THEN
		RETURN NULL;
	END IF;
	IF (p_start AT TIME ZONE 'UTC')::time = time '00:00:00' THEN
		RETURN (p_start AT TIME ZONE 'UTC')::date;
	END IF;
	IF p_zone IS NULL OR btrim(p_zone) = '' THEN
		RETURN NULL;
	END IF;
	BEGIN
		IF (p_start AT TIME ZONE btrim(p_zone))::time = time '00:00:00' THEN
			RETURN (p_start AT TIME ZONE btrim(p_zone))::date;
		END IF;
	EXCEPTION WHEN invalid_parameter_value THEN
		RETURN NULL;
	END;
	RETURN NULL;
END;
$$;

-- Task RPCs call this before writing so the trigger knows which plain dates the
-- caller stated (even when unchanged or NULL). Transaction-local; the trigger
-- clears it after one row.
CREATE OR REPLACE FUNCTION public.onto_mark_plain_dates_supplied(p_payload jsonb)
RETURNS void
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
DECLARE
	v_keys text[] := ARRAY[]::text[];
BEGIN
	IF p_payload IS NOT NULL AND jsonb_typeof(p_payload) = 'object' THEN
		IF p_payload ? 'due_date' THEN
			v_keys := array_append(v_keys, 'due');
		END IF;
		IF p_payload ? 'start_date' THEN
			v_keys := array_append(v_keys, 'start');
		END IF;
	END IF;
	PERFORM set_config('buildos.plain_dates_supplied', array_to_string(v_keys, ','), true);
END;
$$;

CREATE OR REPLACE FUNCTION public.onto_sync_plain_dates()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
	v_supplied text[] := string_to_array(coalesce(current_setting('buildos.plain_dates_supplied', true), ''), ',');
	v_zone text;
BEGIN
	PERFORM set_config('buildos.plain_dates_supplied', '', true);

	-- Due date (tasks and milestones).
	IF NEW.due_at IS NULL THEN
		NEW.due_date := NULL;
	ELSIF 'due' = ANY (v_supplied) THEN
		NULL; -- the caller said which day (or that it is a clock time)
	ELSIF TG_OP = 'INSERT' THEN
		NEW.due_date := coalesce(NEW.due_date, public.onto_plain_due_date(NEW.due_at));
	ELSIF NEW.due_date IS DISTINCT FROM OLD.due_date THEN
		NULL; -- a direct writer set it
	ELSIF NEW.due_at IS DISTINCT FROM OLD.due_at THEN
		NEW.due_date := public.onto_plain_due_date(NEW.due_at);
	END IF;

	IF TG_TABLE_NAME <> 'onto_tasks' THEN
		RETURN NEW;
	END IF;

	-- Start date (tasks).
	IF NEW.start_at IS NULL THEN
		NEW.start_date := NULL;
	ELSIF 'start' = ANY (v_supplied) THEN
		NULL;
	ELSIF TG_OP = 'UPDATE'
		AND (NEW.start_date IS DISTINCT FROM OLD.start_date
			OR NEW.start_at IS NOT DISTINCT FROM OLD.start_at) THEN
		NULL;
	ELSIF TG_OP = 'UPDATE' OR NEW.start_date IS NULL THEN
		SELECT u.timezone INTO v_zone FROM public.users u WHERE u.id = auth.uid();
		IF v_zone IS NULL THEN
			SELECT u.timezone INTO v_zone
			FROM public.onto_actors a
			JOIN public.users u ON u.id = a.user_id
			WHERE a.id = NEW.created_by;
		END IF;
		NEW.start_date := public.onto_plain_start_date(NEW.start_at, v_zone);
	END IF;

	RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.onto_sync_plain_dates() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.onto_mark_plain_dates_supplied(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.onto_mark_plain_dates_supplied(jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.onto_plain_due_date(timestamptz) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.onto_plain_start_date(timestamptz, text) TO authenticated, service_role;

DROP TRIGGER IF EXISTS trg_onto_tasks_plain_dates ON public.onto_tasks;
CREATE TRIGGER trg_onto_tasks_plain_dates
	BEFORE INSERT OR UPDATE OF due_at, start_at, due_date, start_date ON public.onto_tasks
	FOR EACH ROW EXECUTE FUNCTION public.onto_sync_plain_dates();

DROP TRIGGER IF EXISTS trg_onto_milestones_plain_dates ON public.onto_milestones;
CREATE TRIGGER trg_onto_milestones_plain_dates
	BEFORE INSERT OR UPDATE OF due_at, due_date ON public.onto_milestones
	FOR EACH ROW EXECUTE FUNCTION public.onto_sync_plain_dates();

-- Backfill existing rows without touching updated_at or firing the search,
-- embedding and chat-context triggers.
ALTER TABLE public.onto_tasks DISABLE TRIGGER USER;
UPDATE public.onto_tasks t
SET due_date = coalesce(
		public.onto_plain_due_date(t.due_at),
		-- Before the 2026-09-03 date fix the agent path stored a bare due date as
		-- midnight UTC (and showed it a day early in the Americas). Those rows mean
		-- that UTC calendar day.
		CASE
			WHEN t.created_at < timestamptz '2026-09-04 00:00:00+00'
				AND (t.due_at AT TIME ZONE 'UTC')::time = time '00:00:00'
				THEN (t.due_at AT TIME ZONE 'UTC')::date
		END
	),
	start_date = public.onto_plain_start_date(
		t.start_at,
		(SELECT u.timezone FROM public.onto_actors a JOIN public.users u ON u.id = a.user_id WHERE a.id = t.created_by)
	)
WHERE t.due_at IS NOT NULL OR t.start_at IS NOT NULL;
ALTER TABLE public.onto_tasks ENABLE TRIGGER USER;

ALTER TABLE public.onto_milestones DISABLE TRIGGER USER;
UPDATE public.onto_milestones m
SET due_date = coalesce(
		public.onto_plain_due_date(m.due_at),
		CASE
			WHEN m.created_at < timestamptz '2026-09-04 00:00:00+00'
				AND (m.due_at AT TIME ZONE 'UTC')::time = time '00:00:00'
				THEN (m.due_at AT TIME ZONE 'UTC')::date
		END
	)
WHERE m.due_at IS NOT NULL;
ALTER TABLE public.onto_milestones ENABLE TRIGGER USER;

-- Task write RPCs: pass plain dates through and tell the trigger they were stated.
-- onto_task_update_atomic also fixes its error paths: `RAISE 'code' USING
-- MESSAGE = ...` names the message twice, so task_not_found, access_denied and
-- invalid_state_key surfaced as "RAISE option already specified" (42601). The
-- message now leads with the code the callers match on.
CREATE OR REPLACE FUNCTION public.onto_task_create_atomic(p_task jsonb, p_sync_assignees boolean DEFAULT false, p_assignee_actor_ids uuid[] DEFAULT NULL::uuid[], p_assigned_by_actor_id uuid DEFAULT NULL::uuid, p_source text DEFAULT 'manual'::text, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
	v_task_id uuid;
	v_project_id uuid;
	v_created_by uuid;
	v_task public.onto_tasks;
	v_existing public.onto_tasks;
	v_added_ids uuid[];
	v_state_key public.task_state;
	v_state_key_input text;
BEGIN
	IF p_task IS NULL OR jsonb_typeof(p_task) <> 'object' THEN
		RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'p_task is required';
	END IF;

	IF p_source NOT IN ('manual', 'agent', 'import') THEN
		RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('Invalid source: %s', p_source);
	END IF;

	BEGIN
		v_task_id := nullif(p_task->>'id', '')::uuid;
		v_project_id := nullif(p_task->>'project_id', '')::uuid;
		v_created_by := nullif(p_task->>'created_by', '')::uuid;
	EXCEPTION WHEN invalid_text_representation THEN
		RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_task_identifiers';
	END;

	IF v_project_id IS NULL THEN
		RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'p_task.project_id is required';
	END IF;
	IF nullif(p_task->>'title', '') IS NULL THEN
		RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'p_task.title is required';
	END IF;
	IF v_created_by IS NULL THEN
		RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'p_task.created_by is required';
	END IF;
	IF jsonb_typeof(coalesce(p_task->'props', '{}'::jsonb)) <> 'object' THEN
		RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'p_task.props must be an object';
	END IF;

	v_state_key_input := coalesce(nullif(p_task->>'state_key', ''), 'todo');
	BEGIN
		v_state_key := v_state_key_input::public.task_state;
	EXCEPTION WHEN invalid_text_representation THEN
		RAISE EXCEPTION USING
			ERRCODE = '22023',
			MESSAGE = format(
				'invalid_state_key: %s; expected todo, in_progress, blocked, or done',
				v_state_key_input
			);
	END;

	IF NOT public.current_actor_has_project_access(v_project_id, 'write') THEN
		RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'access_denied: no write access to project';
	END IF;

	IF p_idempotency_key IS NOT NULL AND p_idempotency_key <> '' THEN
		SELECT *
		INTO v_existing
		FROM public.onto_tasks
		WHERE idempotency_key = p_idempotency_key
		LIMIT 1;

		IF FOUND THEN
			RETURN jsonb_build_object(
				'task', to_jsonb(v_existing),
				'added_actor_ids', '[]'::jsonb,
				'idempotent_replay', true
			);
		END IF;
	END IF;

	PERFORM public.onto_mark_plain_dates_supplied(p_task);

	BEGIN
		INSERT INTO public.onto_tasks (
			id,
			project_id,
			title,
			description,
			type_key,
			state_key,
			priority,
			start_at,
			due_at,
			start_date,
			due_date,
			completed_at,
			props,
			created_by,
			idempotency_key
		)
		VALUES (
			coalesce(v_task_id, gen_random_uuid()),
			v_project_id,
			p_task->>'title',
			p_task->>'description',
			coalesce(nullif(p_task->>'type_key', ''), 'task.default'),
			v_state_key,
			nullif(p_task->>'priority', '')::integer,
			nullif(p_task->>'start_at', '')::timestamptz,
			nullif(p_task->>'due_at', '')::timestamptz,
			-- Plain dates (no time). Left out, the date trigger reads them off the instants.
			nullif(p_task->>'start_date', '')::date,
			nullif(p_task->>'due_date', '')::date,
			CASE
				WHEN p_task ? 'completed_at'
					THEN nullif(p_task->>'completed_at', '')::timestamptz
				ELSE NULL
			END,
			coalesce(p_task->'props', '{}'::jsonb),
			v_created_by,
			nullif(p_idempotency_key, '')
		)
		RETURNING * INTO v_task;
	EXCEPTION WHEN unique_violation THEN
		IF p_idempotency_key IS NOT NULL AND p_idempotency_key <> '' THEN
			SELECT *
			INTO v_existing
			FROM public.onto_tasks
			WHERE idempotency_key = p_idempotency_key
			LIMIT 1;

			IF FOUND THEN
				RETURN jsonb_build_object(
					'task', to_jsonb(v_existing),
					'added_actor_ids', '[]'::jsonb,
					'idempotent_replay', true
				);
			END IF;
		END IF;
		RAISE;
	END;

	IF p_sync_assignees
		AND p_assignee_actor_ids IS NOT NULL
		AND array_length(p_assignee_actor_ids, 1) > 0 THEN
		IF p_assigned_by_actor_id IS NULL THEN
			RAISE EXCEPTION USING
				ERRCODE = '22023',
				MESSAGE = 'p_assigned_by_actor_id is required when syncing assignees';
		END IF;

		INSERT INTO public.onto_task_assignees (
			project_id,
			task_id,
			assignee_actor_id,
			assigned_by_actor_id,
			source
		)
		SELECT
			v_project_id,
			v_task.id,
			actor_id,
			p_assigned_by_actor_id,
			p_source
		FROM unnest(p_assignee_actor_ids) AS actor_id
		ON CONFLICT (task_id, assignee_actor_id) DO NOTHING;

		v_added_ids := p_assignee_actor_ids;
	ELSE
		v_added_ids := '{}'::uuid[];
	END IF;

	RETURN jsonb_build_object(
		'task', to_jsonb(v_task),
		'added_actor_ids', coalesce(to_jsonb(v_added_ids), '[]'::jsonb),
		'idempotent_replay', false
	);
END;
$function$;

CREATE OR REPLACE FUNCTION public.onto_task_update_atomic(p_task_id uuid, p_updates jsonb, p_sync_assignees boolean, p_assignee_actor_ids uuid[], p_assigned_by_actor_id uuid, p_source text DEFAULT 'manual'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
    v_project_id uuid;
    v_task public.onto_tasks;
    v_existing_ids uuid[];
    v_next_ids uuid[];
    v_added_ids uuid[];
    v_removed_ids uuid[];
    v_state_key_input text;
    v_state_key task_state;
begin
    if p_task_id is null then
        raise exception 'p_task_id is required' using errcode = '22023';
    end if;

    if p_updates is null then
        raise exception 'p_updates is required (use ''{}''::jsonb for no-op)'
            using errcode = '22023';
    end if;

    if p_source not in ('manual', 'agent', 'import') then
        raise exception 'Invalid source: %', p_source using errcode = '22023';
    end if;

    -- Pre-validate the state_key input so we can return a targeted error
    -- instead of an opaque "invalid input value for enum" from the UPDATE.
    if p_updates ? 'state_key' then
        v_state_key_input := p_updates->>'state_key';
        if v_state_key_input is null or v_state_key_input = '' then
            raise exception using errcode = '22023',
                message = 'invalid_state_key: state_key cannot be null or empty';
        end if;
        begin
            v_state_key := v_state_key_input::task_state;
        exception when invalid_text_representation then
            raise exception using errcode = '22023',
                message = format(
                    'invalid_state_key: Invalid state_key: %s. Expected one of todo, in_progress, blocked, done',
                    v_state_key_input
                );
        end;
    end if;

    -- Lock the task row to serialize concurrent updates
    select * into v_task
    from public.onto_tasks
    where id = p_task_id and deleted_at is null
    for update;

    if not found then
        raise exception using errcode = 'P0002',
            message = 'task_not_found: Task not found or already deleted';
    end if;

    v_project_id := v_task.project_id;

    -- Explicit authorization check (RLS enforces this too, but we want a
    -- clean error code rather than a silent zero-row result).
    if not public.current_actor_has_project_access(v_project_id, 'write') then
        raise exception using errcode = '42501',
            message = 'access_denied: No write access to project';
    end if;

    -- The caller merged props from this exact version. Check under the row
    -- lock, before any task/assignee write; the relationship wrapper takes
    -- the project lock first. Older callers that omit the guard keep working.
    if p_updates ? '_expected_updated_at'
       and v_task.updated_at is distinct from (p_updates->>'_expected_updated_at')::timestamptz then
        raise exception using errcode = '40001', message = 'task_props_version_conflict';
    end if;

    -- Apply the partial task update. Only keys present in p_updates are
    -- touched; null values are applied as explicit NULLs (when the key is
    -- present), matching the TypeScript PATCH semantics.
    --
    -- NOTE: state_key uses the pre-validated v_state_key variable so both
    -- CASE branches share the task_state enum type and PostgreSQL can plan
    -- the UPDATE without a type mismatch.
    perform public.onto_mark_plain_dates_supplied(p_updates);

    update public.onto_tasks t set
        title        = case when p_updates ? 'title'        then p_updates->>'title'                             else t.title end,
        description  = case when p_updates ? 'description'  then p_updates->>'description'                       else t.description end,
        priority     = case when p_updates ? 'priority'     then nullif(p_updates->>'priority', '')::int         else t.priority end,
        type_key     = case when p_updates ? 'type_key'     then p_updates->>'type_key'                          else t.type_key end,
        state_key    = case when p_updates ? 'state_key'    then v_state_key                                     else t.state_key end,
        start_at     = case when p_updates ? 'start_at'     then nullif(p_updates->>'start_at', '')::timestamptz else t.start_at end,
        due_at       = case when p_updates ? 'due_at'       then nullif(p_updates->>'due_at', '')::timestamptz   else t.due_at end,
        start_date   = case when p_updates ? 'start_date'   then nullif(p_updates->>'start_date', '')::date     else t.start_date end,
        due_date     = case when p_updates ? 'due_date'     then nullif(p_updates->>'due_date', '')::date       else t.due_date end,
        completed_at = case when p_updates ? 'completed_at' then nullif(p_updates->>'completed_at', '')::timestamptz else t.completed_at end,
        props        = case when p_updates ? 'props'        then coalesce(p_updates->'props', t.props)           else t.props end,
        updated_at   = now()
    where t.id = p_task_id
    returning t.* into v_task;

    -- Assignee sync (same transaction as the task update).
    if p_sync_assignees then
        if p_assigned_by_actor_id is null then
            raise exception 'p_assigned_by_actor_id is required when syncing assignees'
                using errcode = '22023';
        end if;

        select coalesce(array_agg(assignee_actor_id), '{}'::uuid[])
          into v_existing_ids
          from public.onto_task_assignees
         where task_id = p_task_id and project_id = v_project_id;

        v_next_ids := coalesce(p_assignee_actor_ids, '{}'::uuid[]);

        -- Compute add/remove deltas
        select coalesce(array_agg(x), '{}'::uuid[])
          into v_added_ids
          from unnest(v_next_ids) as x
         where x <> all(v_existing_ids);

        select coalesce(array_agg(x), '{}'::uuid[])
          into v_removed_ids
          from unnest(v_existing_ids) as x
         where x <> all(v_next_ids);

        if array_length(v_removed_ids, 1) > 0 then
            delete from public.onto_task_assignees
             where task_id = p_task_id
               and project_id = v_project_id
               and assignee_actor_id = any (v_removed_ids);
        end if;

        if array_length(v_added_ids, 1) > 0 then
            insert into public.onto_task_assignees
                (project_id, task_id, assignee_actor_id, assigned_by_actor_id, source)
            select v_project_id, p_task_id, actor_id, p_assigned_by_actor_id, p_source
              from unnest(v_added_ids) as actor_id;
        end if;
    else
        v_added_ids   := '{}'::uuid[];
        v_removed_ids := '{}'::uuid[];
    end if;

    return jsonb_build_object(
        'task', to_jsonb(v_task),
        'added_actor_ids', coalesce(to_jsonb(v_added_ids), '[]'::jsonb),
        'removed_actor_ids', coalesce(to_jsonb(v_removed_ids), '[]'::jsonb)
    );
end;
$function$;
