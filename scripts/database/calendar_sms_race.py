# scripts/database/calendar_sms_race.py
"""Hold a committed-to-be send in one session while a replay tries the same occurrence."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import os
import subprocess
import time


def check_calendar_sms_race(db, database):
    fixture = Path(__file__).resolve().parents[2] / 'supabase/tests/fixtures/calendar_sms_occurrences.sql'
    db.sql(file=fixture, database=database)
    # Bypass the daily cap so only occurrence identity can stop this replay.
    reserve = """SET ROLE service_role; SELECT public.schedule_calendar_sms_once(
        '17100000-0000-4000-8000-000000000001','17100000-0000-4000-8000-000000000002',
        jsonb_build_object('event_start',(SELECT event_start FROM public.task_calendar_events WHERE id='17100000-0000-4000-8000-000000000002'),
                           'scheduled_for',now()+interval '1 hour','generated_via','template','message_content','reminder'),true);"""
    env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
    env['PGOPTIONS'] = '-c statement_timeout=15000 -c idle_in_transaction_session_timeout=20000'
    with subprocess.Popen(db.command(database), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, text=True, env=env) as first:
        try:
            first.stdin.write('BEGIN; ' + reserve + '\n')
            first.stdin.flush()
            if first.stdout.readline().strip() != 't':
                raise AssertionError('first session did not reserve one send')
            with ThreadPoolExecutor(max_workers=1) as pool:
                second = pool.submit(db.sql, "SET application_name='calendar_sms_replay'; " + reserve, database=database)
                deadline = time.monotonic() + 8
                blocked = False
                while not second.done() and time.monotonic() < deadline:
                    blocked = db.sql("""SELECT EXISTS(SELECT FROM pg_stat_activity WHERE datname=current_database()
                        AND application_name='calendar_sms_replay' AND wait_event_type='Lock');""", database=database).strip() == 't'
                    if blocked:
                        break
                    time.sleep(0.025)
                first.stdin.write('COMMIT;\n')
                first.stdin.flush()
                _, error = first.communicate(timeout=20)
                if first.returncode or not blocked or second.result(timeout=20).strip() != 'f':
                    raise AssertionError('overlapping replay did not wait and skip: ' + error)
            counts = db.sql("""SELECT (SELECT count(*) FROM public.scheduled_sms_messages),
                (SELECT count(*) FROM public.sms_messages), (SELECT count(*) FROM public.queue_jobs WHERE job_type='send_sms'),
                (SELECT daily_sms_count FROM public.user_sms_preferences WHERE user_id='17100000-0000-4000-8000-000000000001');""", database=database)
            if counts.strip() != '1|1|1|1':
                raise AssertionError('unexpected calendar reservation counts: ' + counts)
            print('PASS concurrent calendar SMS reservation', flush=True)
        finally:
            if first.poll() is None:
                first.kill()
                first.communicate()
