-- supabase/migrations/20261203110000_retire_onto_schema_empty_tables.sql
-- Retire the original `onto` schema, step 1 of 2: drop its 21 empty tables.
--
-- The live project model is public.onto_*. The old `onto` namespace has not been reachable
-- from the Data API since the November 1, 2025 move (ADR-003). Assessment:
-- docs/reports/onto-schema-retirement-2026-12-03.md
--
-- Every table below had zero rows and zero lifetime inserts/updates/deletes on 2026-12-03.
-- The migration locks them, rechecks that each is still empty, and drops them in one RESTRICT
-- statement (projects and documents reference each other, so they go together). Any new row or
-- any new dependent object aborts the whole transaction.
--
-- None of these tables references public.users, so this step does not lock it.
-- The four populated tables (actors, templates, facet_definitions, facet_values), the two
-- helper functions and the two enums are retired by 20261203110100 after archive verification.

begin;

set local lock_timeout = '3s';

lock table
	onto.assignments,
	onto.decisions,
	onto.deliverable_versions,
	onto.deliverables,
	onto.document_versions,
	onto.documents,
	onto.edges,
	onto.goals,
	onto.insights,
	onto.metric_points,
	onto.metrics,
	onto.milestones,
	onto.permissions,
	onto.plans,
	onto.projects,
	onto.requirements,
	onto.risks,
	onto.signals,
	onto.sources,
	onto.tasks,
	onto.tools
in access exclusive mode;

do $block$
declare
	v_table text;
	v_rows bigint;
begin
	foreach v_table in array array[
		'assignments', 'decisions', 'deliverable_versions', 'deliverables', 'document_versions',
		'documents', 'edges', 'goals', 'insights', 'metric_points', 'metrics', 'milestones',
		'permissions', 'plans', 'projects', 'requirements', 'risks', 'signals', 'sources', 'tasks',
		'tools'
	]
	loop
		execute format('select count(*) from onto.%I', v_table) into v_rows;
		if v_rows <> 0 then
			raise exception 'Refusing to retire onto.%: expected 0 rows, found %', v_table, v_rows
				using errcode = '40001';
		end if;
	end loop;
end
$block$;

drop table
	onto.assignments,
	onto.decisions,
	onto.deliverable_versions,
	onto.deliverables,
	onto.document_versions,
	onto.documents,
	onto.edges,
	onto.goals,
	onto.insights,
	onto.metric_points,
	onto.metrics,
	onto.milestones,
	onto.permissions,
	onto.plans,
	onto.projects,
	onto.requirements,
	onto.risks,
	onto.signals,
	onto.sources,
	onto.tasks,
	onto.tools
restrict;

do $block$
declare
	v_remaining text[];
begin
	select coalesce(array_agg(c.relname::text order by c.relname), '{}')
	into v_remaining
	from pg_class c
	join pg_namespace n on n.oid = c.relnamespace
	where n.nspname = 'onto' and c.relkind in ('r', 'p', 'v', 'm', 'f');

	if v_remaining is distinct from array['actors', 'facet_definitions', 'facet_values', 'templates'] then
		raise exception 'Unexpected relations left in onto: %', v_remaining;
	end if;
end
$block$;

commit;
