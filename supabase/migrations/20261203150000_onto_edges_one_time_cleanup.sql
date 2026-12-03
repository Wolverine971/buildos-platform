-- supabase/migrations/20261203150000_onto_edges_one_time_cleanup.sql
-- One-time cleanup of project links (onto_edges), so every reader sees one name per meaning.
--
-- Before: 2,266 links using 34 names for about 6 meanings. Dry run 2026-12-03 found:
--   575 links renamed to their standard name (e.g. goal "has" milestone -> has_milestone,
--     plan "contains" task -> has_task, task "contributes_to" milestone -> targets_milestone)
--   69 links deleted: 32 task/doc pairs saved twice, 19 retired project-level links,
--     11 pointing at records that no longer exist, 2 crossing projects, plus exact doubles
--   18 tasks with two homes: 16 Wayne Strategies outreach tasks moved to a newer plan without
--     the old link being removed (keep the newest plan), 2 in a goal and a plan (plan stays the
--     home, the goal becomes "supports_goal").
--
-- Rules:
--   * Links touching soft-deleted items are kept, so restoring an item restores its links.
--     Readers skip them; the 30-day purge removes them.
--   * A task has one home (plan, then milestone, then goal; live before deleted; newest wins).
--     A losing goal becomes task supports_goal goal, a losing milestone becomes task
--     targets_milestone milestone, a losing plan is removed. Plans: milestone, then goal.
--   * task_has_document stays the task-to-doc name (the task documents panel reads it).
--
-- Undo: every row as it was is copied to private.onto_edges_cleanup_backup_20261203 first.
--   Restore = delete the current row for each edge_id and re-insert
--   jsonb_populate_record(null::public.onto_edges, edge_row).

begin;

set local lock_timeout = '5s';

-- One jsonb value per link (no project_id column, so project folds need no policy for it).
-- Holds ids and link names only. Drop it after 2026-12-31 once the cleanup is confirmed.
create table private.onto_edges_cleanup_backup_20261203 as
select e.id as edge_id, to_jsonb(e) as edge_row, now() as backed_up_at
from public.onto_edges e;

revoke all on table private.onto_edges_cleanup_backup_20261203 from public, anon, authenticated;
grant select on table private.onto_edges_cleanup_backup_20261203 to service_role;

-- Project an entity belongs to (the project itself for kind 'project'); null if missing.
create function pg_temp.edge_entity_project(p_kind text, p_id uuid)
returns uuid
language sql
stable
as $fn$
	select case p_kind
		when 'project' then (select p.id from public.onto_projects p where p.id = p_id)
		when 'goal' then (select x.project_id from public.onto_goals x where x.id = p_id)
		when 'milestone' then (select x.project_id from public.onto_milestones x where x.id = p_id)
		when 'plan' then (select x.project_id from public.onto_plans x where x.id = p_id)
		when 'task' then (select x.project_id from public.onto_tasks x where x.id = p_id)
		when 'document' then (select x.project_id from public.onto_documents x where x.id = p_id)
		when 'risk' then (select x.project_id from public.onto_risks x where x.id = p_id)
		when 'event' then (select x.project_id from public.onto_events x where x.id = p_id)
	end;
$fn$;

create function pg_temp.edge_entity_deleted(p_kind text, p_id uuid)
returns boolean
language sql
stable
as $fn$
	select coalesce(case p_kind
		when 'goal' then (select x.deleted_at is not null from public.onto_goals x where x.id = p_id)
		when 'milestone' then (select x.deleted_at is not null from public.onto_milestones x where x.id = p_id)
		when 'plan' then (select x.deleted_at is not null from public.onto_plans x where x.id = p_id)
	end, false);
$fn$;

do $cleanup$
declare
	v_rows integer;
	v_before integer;
	v_after integer;
	v_multi integer;
begin
	select count(*) into v_before from public.onto_edges;

	-- 1. Links to kinds whose tables were retired, or to records that no longer exist.
	delete from public.onto_edges e
	where e.src_kind in ('output', 'template')
		or e.dst_kind in ('output', 'template')
		or (
			e.src_kind in ('project', 'goal', 'milestone', 'plan', 'task', 'document', 'risk', 'event')
			and pg_temp.edge_entity_project(e.src_kind, e.src_id) is null
		)
		or (
			e.dst_kind in ('project', 'goal', 'milestone', 'plan', 'task', 'document', 'risk', 'event')
			and pg_temp.edge_entity_project(e.dst_kind, e.dst_id) is null
		);
	get diagnostics v_rows = row_count;
	raise notice 'deleted % links to missing records', v_rows;

	-- 2. Links whose two ends sit in different projects.
	delete from public.onto_edges e
	where e.src_kind in ('goal', 'milestone', 'plan', 'task', 'document', 'risk', 'event')
		and e.dst_kind in ('goal', 'milestone', 'plan', 'task', 'document', 'risk', 'event')
		and pg_temp.edge_entity_project(e.src_kind, e.src_id)
			is distinct from pg_temp.edge_entity_project(e.dst_kind, e.dst_id);
	get diagnostics v_rows = row_count;
	raise notice 'deleted % links crossing projects', v_rows;

	-- 3. Retired project-level links (project membership lives in project_id).
	delete from public.onto_edges e
	where e.src_kind = 'project' and e.rel in ('has', 'has_output', 'uses_template');
	get diagnostics v_rows = row_count;
	raise notice 'deleted % retired project links', v_rows;

	-- 4. Rename old names to the standard name for that pair of kinds.
	update public.onto_edges e
	set
		rel = m.new_rel,
		src_kind = case when m.swap then e.dst_kind else e.src_kind end,
		src_id = case when m.swap then e.dst_id else e.src_id end,
		dst_kind = case when m.swap then e.src_kind else e.dst_kind end,
		dst_id = case when m.swap then e.src_id else e.dst_id end
	from (
		values
			('goal', 'has', 'milestone', 'has_milestone', false),
			('goal', 'has', 'plan', 'has_plan', false),
			('goal', 'has', 'task', 'has_task', false),
			('plan', 'has', 'task', 'has_task', false),
			('plan', 'contains', 'task', 'has_task', false),
			('milestone', 'has', 'plan', 'has_plan', false),
			('milestone', 'has', 'task', 'has_task', false),
			('milestone', 'contains', 'task', 'has_task', false),
			('milestone', 'has', 'risk', 'has_risk', false),
			('task', 'contributes_to', 'milestone', 'targets_milestone', false),
			('plan', 'implements', 'milestone', 'targets_milestone', false),
			('plan', 'led_to', 'milestone', 'targets_milestone', false),
			('plan', 'supports', 'goal', 'supports_goal', false),
			('task', 'supports', 'goal', 'supports_goal', false),
			('goal', 'achieved_by', 'plan', 'supports_goal', true),
			('goal', 'achieved_by', 'task', 'supports_goal', true),
			('task', 'belongs_to_plan', 'plan', 'has_task', true),
			('milestone', 'has', 'document', 'references', false),
			('milestone', 'has_document', 'document', 'references', false),
			('goal', 'has_document', 'document', 'references', false),
			('plan', 'has_document', 'document', 'references', false),
			('document', 'documents', 'milestone', 'references', false),
			('risk', 'mitigated_by', 'milestone', 'mitigates', true),
			('risk', 'mitigated_by', 'plan', 'mitigates', true),
			('risk', 'mitigated_by', 'task', 'mitigates', true),
			('risk', 'threatened', 'goal', 'threatens', false),
			('risk', 'threatened', 'milestone', 'threatens', false),
			('risk', 'threatened', 'task', 'threatens', false)
	) as m(src_kind, rel, dst_kind, new_rel, swap)
	where e.src_kind = m.src_kind and e.rel = m.rel and e.dst_kind = m.dst_kind;
	get diagnostics v_rows = row_count;
	raise notice 'renamed % links', v_rows;

	-- 5. Exact doubles (same from, name, to): keep the oldest.
	delete from public.onto_edges e
	using public.onto_edges older
	where older.src_id = e.src_id
		and older.dst_id = e.dst_id
		and older.rel = e.rel
		and (older.created_at, older.id) < (e.created_at, e.id);
	get diagnostics v_rows = row_count;
	raise notice 'deleted % exact doubles', v_rows;

	-- 6. The same meaning saved twice under two names.
	delete from public.onto_edges e
	where (
			e.src_kind = 'task' and e.rel = 'supports_goal' and e.dst_kind = 'goal'
			and exists (
				select 1 from public.onto_edges h
				where h.src_id = e.dst_id and h.dst_id = e.src_id and h.rel = 'has_task'
			)
		)
		or (
			e.src_kind = 'plan' and e.rel = 'supports_goal' and e.dst_kind = 'goal'
			and exists (
				select 1 from public.onto_edges h
				where h.src_id = e.dst_id and h.dst_id = e.src_id and h.rel = 'has_plan'
			)
		)
		or (
			e.src_kind = 'task' and e.rel = 'targets_milestone' and e.dst_kind = 'milestone'
			and exists (
				select 1 from public.onto_edges h
				where h.src_id = e.dst_id and h.dst_id = e.src_id and h.rel = 'has_task'
			)
		)
		or (
			e.rel = 'references'
			and (
				(e.src_kind = 'task' and e.dst_kind = 'document' and exists (
					select 1 from public.onto_edges h
					where h.src_id = e.src_id and h.dst_id = e.dst_id and h.rel = 'task_has_document'
				))
				or (e.src_kind = 'document' and e.dst_kind = 'task' and exists (
					select 1 from public.onto_edges h
					where h.src_id = e.dst_id and h.dst_id = e.src_id and h.rel = 'task_has_document'
				))
			)
		);
	get diagnostics v_rows = row_count;
	raise notice 'deleted % same-meaning doubles', v_rows;

	-- 7. One home per task and per plan.
	create temp table _homes on commit drop as
	select
		e.id,
		e.src_kind,
		e.src_id,
		e.dst_kind,
		e.dst_id,
		row_number() over (
			partition by e.dst_id
			order by
				pg_temp.edge_entity_deleted(e.src_kind, e.src_id),
				case e.src_kind when 'plan' then 0 when 'milestone' then 1 when 'goal' then 2 else 3 end,
				e.created_at desc,
				e.id
		) as rank
	from public.onto_edges e
	where (e.dst_kind = 'task' and e.rel = 'has_task' and e.src_kind in ('plan', 'milestone', 'goal'))
		or (e.dst_kind = 'plan' and e.rel = 'has_plan' and e.src_kind in ('milestone', 'goal'));

	-- Losing goal or milestone homes that already have the matching link are removed.
	delete from public.onto_edges e
	using _homes h
	where e.id = h.id
		and h.rank > 1
		and h.src_kind in ('goal', 'milestone')
		and exists (
			select 1 from public.onto_edges x
			where x.src_id = h.dst_id
				and x.dst_id = h.src_id
				and x.rel = case h.src_kind when 'goal' then 'supports_goal' else 'targets_milestone' end
		);

	-- Other losing goal or milestone homes become supports_goal / targets_milestone.
	update public.onto_edges e
	set
		rel = case h.src_kind when 'goal' then 'supports_goal' else 'targets_milestone' end,
		src_kind = h.dst_kind,
		src_id = h.dst_id,
		dst_kind = h.src_kind,
		dst_id = h.src_id,
		props = coalesce(e.props, '{}'::jsonb) - 'is_primary'
	from _homes h
	where e.id = h.id and h.rank > 1 and h.src_kind in ('goal', 'milestone');
	get diagnostics v_rows = row_count;
	raise notice 'turned % extra goal or milestone homes into supports/aims links', v_rows;

	-- Losing plan homes for a task are removed (a task sits in one plan).
	delete from public.onto_edges e
	using _homes h
	where e.id = h.id and h.rank > 1 and h.src_kind = 'plan';
	get diagnostics v_rows = row_count;
	raise notice 'removed % older plan homes', v_rows;

	-- The remaining home is the primary one.
	update public.onto_edges e
	set props = coalesce(e.props, '{}'::jsonb) || '{"is_primary": true}'::jsonb
	from _homes h
	where e.id = h.id and h.rank = 1
		and exists (select 1 from _homes other where other.dst_id = h.dst_id and other.rank > 1)
		and coalesce((e.props ->> 'is_primary')::boolean, false) is distinct from true;

	-- 8. Checks: no item left with two homes, nothing gained.
	select count(*) into v_multi
	from (
		select e.dst_id
		from public.onto_edges e
		where (e.dst_kind = 'task' and e.rel = 'has_task')
			or (e.dst_kind = 'plan' and e.rel = 'has_plan')
		group by e.dst_id
		having count(*) > 1
	) m;
	if v_multi > 0 then
		raise exception 'cleanup left % items with more than one home', v_multi;
	end if;

	select count(*) into v_after from public.onto_edges;
	if v_after > v_before then
		raise exception 'cleanup grew the links table from % to %', v_before, v_after;
	end if;
	raise notice 'links: % before, % after', v_before, v_after;
end;
$cleanup$;

commit;
