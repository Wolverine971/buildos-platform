-- supabase/migrations/20261203110100_retire_onto_schema_archived_tables.sql
-- Retire the original `onto` schema, step 2 of 2: drop the four archived tables, the two
-- helper functions, the two enums and the empty schema.
--
-- Requires 20261203110000 (the 21 empty tables) to have run first.
-- Assessment: docs/reports/onto-schema-retirement-2026-12-03.md
--
-- External archive verified 2026-12-03 (restored into a disposable PostgreSQL 16.13 database,
-- all 25 table definitions, 24 FKs, 5 triggers, 2 functions, 2 enums and every row compared):
-- package: onto-schema-2026-12-03T14-06-16Z
-- onto.actors:            1 / 3cc12e44f455ab0884bbc9706d4797dcf51197d71999a9e4c73d70f7ad201f9b
-- onto.facet_definitions: 3 / 5ccc8ddbdece64346fe6e22f694b3e3c80da182315691e6a10a45276c6931dc9
-- onto.facet_values:     20 / 654a3c836b2aabe5e7a6311cd3706237c4e1867e989b673de4fadd2cbe7ce603
-- onto.templates:        20 / 5cb6703e1e77799e03bd1cc1db851cf13e27ba0649528d86015205310707a406
--
-- Checksum: sha256 of string_agg(to_jsonb(row)::text, E'\n' ORDER BY to_jsonb(row)::text) with
-- TimeZone = UTC. It catches a same-count edit made after the export.
--
-- Locking: onto.actors.user_id references public.users, so dropping onto.actors removes two FK
-- triggers from public.users and briefly takes an exclusive lock on it. lock_timeout keeps any
-- wait to 3 seconds; if it times out, nothing changes and the file can be run again.
-- Production runs PostgreSQL 15; the local rehearsals ran on 16. The production dry run
-- (COMMIT swapped for ROLLBACK) is the check that counts.

begin;

set local lock_timeout = '3s';
set local timezone = 'UTC';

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
		raise exception 'Run 20261203110000 first. Relations in onto: %', v_remaining;
	end if;
end
$block$;

lock table onto.actors, onto.facet_definitions, onto.facet_values, onto.templates
in access exclusive mode;

insert into private.schema_retirement_archives (dataset, archive_package, row_count, sha256)
values
	('onto.actors', 'onto-schema-2026-12-03T14-06-16Z', 1, '3cc12e44f455ab0884bbc9706d4797dcf51197d71999a9e4c73d70f7ad201f9b'),
	('onto.facet_definitions', 'onto-schema-2026-12-03T14-06-16Z', 3, '5ccc8ddbdece64346fe6e22f694b3e3c80da182315691e6a10a45276c6931dc9'),
	('onto.facet_values', 'onto-schema-2026-12-03T14-06-16Z', 20, '654a3c836b2aabe5e7a6311cd3706237c4e1867e989b673de4fadd2cbe7ce603'),
	('onto.templates', 'onto-schema-2026-12-03T14-06-16Z', 20, '5cb6703e1e77799e03bd1cc1db851cf13e27ba0649528d86015205310707a406')
on conflict (dataset) do update
set archive_package = excluded.archive_package,
	row_count = excluded.row_count,
	sha256 = excluded.sha256,
	verified_at = now();

do $block$
declare
	v_receipt record;
	v_rows bigint;
	v_sha256 text;
begin
	for v_receipt in
		select dataset, row_count, sha256
		from private.schema_retirement_archives
		where dataset in ('onto.actors', 'onto.facet_definitions', 'onto.facet_values', 'onto.templates')
	loop
		execute format(
			'select count(*), encode(sha256(convert_to(coalesce(string_agg(to_jsonb(x)::text, E''\n'' order by to_jsonb(x)::text), ''''), ''UTF8'')), ''hex'') from %s x',
			v_receipt.dataset
		)
		into v_rows, v_sha256;

		if v_rows <> v_receipt.row_count or v_sha256 <> v_receipt.sha256 then
			raise exception 'Refusing to retire %: archive has % rows / %, table has % rows / %',
				v_receipt.dataset, v_receipt.row_count, v_receipt.sha256, v_rows, v_sha256
				using errcode = '40001';
		end if;
	end loop;
end
$block$;

create temp table onto_retirement_users_triggers on commit drop as
select count(*) as before_count
from pg_trigger
where tgrelid = 'public.users'::regclass;

drop table onto.actors, onto.facet_definitions, onto.facet_values, onto.templates restrict;
drop function onto.ensure_actor_for_user(uuid) restrict;
drop function onto.set_updated_at() restrict;
drop type onto.actor_kind restrict;
drop type onto.template_status restrict;
drop schema onto restrict;

do $block$
declare
	v_before bigint;
	v_after bigint;
begin
	if to_regnamespace('onto') is not null then
		raise exception 'Schema onto still exists';
	end if;

	select before_count into v_before from onto_retirement_users_triggers;
	select count(*) into v_after from pg_trigger where tgrelid = 'public.users'::regclass;
	if v_after <> v_before - 2 then
		raise exception 'Expected exactly 2 triggers removed from public.users, before % after %',
			v_before, v_after;
	end if;

	if to_regclass('public.onto_actors') is null
		or to_regclass('public.onto_facet_definitions') is null
		or to_regclass('public.onto_facet_values') is null
		or to_regprocedure('public.ensure_actor_for_user(uuid)') is null then
		raise exception 'An active public.onto_* object is missing after retirement';
	end if;
end
$block$;

commit;
