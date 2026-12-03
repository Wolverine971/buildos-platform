-- supabase/migrations/20261203020000_knowledge_member_of.sql
-- Knowledge graph: "Was part of" (member_of), person → organization (tasker 174).
--
-- A unit, course, team or group a person belonged to. It is separate from works_at on purpose:
-- paid research, the same-person checks and the "fill only" import rule all treat works_at as
-- the employer, so a hand-added "served in 1st Force Recon" must not look like a job. Private
-- by default and never a public fact on a person (shareable_subject_kinds is empty). The
-- vocabulary in packages/shared-agent-ops/src/knowledge/vocabulary.ts mirrors this row
-- (contacts-import.test.ts checks they match).
--
-- Rollback: DELETE FROM public.knowledge_predicates WHERE key = 'member_of';
--   (fails while facts use it; retract those first).
BEGIN;

SET LOCAL lock_timeout = '5s';

INSERT INTO public.knowledge_predicates
	(key, label, inverse_label, description, value_type, subject_kinds, object_kinds, cardinality, shareable_subject_kinds, qualifier_keys, sort_order)
VALUES
	('member_of', 'Was part of', 'Members', 'The person belonged to this unit, course, team or group (an organization) without it being their employer. Use qualifiers for role and years.', 'entity', '{person}', '{org}', 'many', '{}', '{role,start,end}', 207)
ON CONFLICT (key) DO NOTHING;

COMMIT;
