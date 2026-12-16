-- BuildOS • signup cohort, first normal project, complete UTC days
-- Read only. Counts accounts, never returns IDs, contact details or content.
with cohort as (
  select id, created_at, signup_source
  from public.users
  where not coalesce(is_admin, false)
    and lower(email) not like '%@example.com'
    and lower(email) not like '%@build-os.com'
    and deletion_status is distinct from 'deleted'
    and created_at >= timestamptz '2026-09-16 00:00:00+00'
    and created_at <  timestamptz '2026-12-09 00:00:00+00'
), changes as (
  select c.id as uid, p.id as project, l.created_at as t
  from cohort c
  join public.onto_project_logs l on l.changed_by = c.id
  join public.onto_projects p on p.id = l.project_id and p.kind = 'project'
  where l.created_at >= c.created_at
    and l.created_at < timestamptz '2026-12-16 00:00:00+00'
), first_change as (
  select distinct on (uid) uid, project, t as t0
  from changes order by uid, t, project
), windows as (
  select f.uid, f.t0,
    bool_or(c.t >= f.t0 + interval '24 hours' and c.t < f.t0 + interval '168 hours') as week1,
    bool_or(c.t >= f.t0 + interval '168 hours' and c.t < f.t0 + interval '336 hours') as week2
  from first_change f join changes c on c.uid = f.uid and c.project = f.project
  group by f.uid, f.t0
)
select count(*) as signups, count(c.signup_source) as source_known,
       count(w.uid) as first_change,
       count(*) filter (where w.t0 <= timestamptz '2026-12-02 00:00:00+00') as full_followup,
       count(*) filter (where w.week1) as returned_in_week1,
       count(*) filter (where w.week1 and w.week2) as both_weeks,
       count(*) filter (where w.week1 and w.week2 and c.signup_source='skill:story_driven_content_craft') as both_story_skill
from cohort c left join windows w on c.id = w.uid;
