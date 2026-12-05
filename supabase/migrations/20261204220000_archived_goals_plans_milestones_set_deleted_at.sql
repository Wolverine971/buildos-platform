-- supabase/migrations/20261204220000_archived_goals_plans_milestones_set_deleted_at.sql
--
-- Goals, plans and milestones now archive like tasks: deleted_at moves with archived_at
-- (the app's Archive button and the BuildOS connector both write both). Rows archived
-- earlier through the connector or chat set archived_at alone, so they still show in the
-- project graph and the app's Archived list can't restore them. Give them the matching
-- deleted_at (20 rows on 2026-12-04).
--
-- The 30-day privacy purge erases rows by deleted_at age. Since
-- 20261204210000_purge_keeps_archived_goals_plans_milestones it skips archived goals,
-- plans and milestones; without it this backfill would hand most of these rows (archived
-- over 30 days ago) straight to the purge. Refuse to run unless that fix is in place.

do $$
begin
	if position(
		'''goal'',''plan'',''milestone'''
		in replace(pg_get_functiondef('public.purge_privacy_onto_items(text, uuid[])'::regprocedure), ' ', '')
	) = 0 then
		raise exception 'Apply 20261204210000_purge_keeps_archived_goals_plans_milestones first: the purge would erase these archived rows';
	end if;
end
$$;

update public.onto_goals
set deleted_at = archived_at
where archived_at is not null and deleted_at is null;

update public.onto_plans
set deleted_at = archived_at
where archived_at is not null and deleted_at is null;

update public.onto_milestones
set deleted_at = archived_at
where archived_at is not null and deleted_at is null;
