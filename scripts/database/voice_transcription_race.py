# scripts/database/voice_transcription_race.py
"""Contend on one note in two independent sessions, then disconnect the winner."""
from pathlib import Path
import os
import subprocess


def check_voice_transcription_race(db, database):
    db.sql(file=Path(__file__).resolve().parents[2] / 'supabase/tests/fixtures/voice_note_transcription_dispatch.sql',
           database=database)
    note = '17130000-0000-4000-8000-000000000002'

    def claim(row, token):
        return f"""public.claim_voice_note_transcription('{note}', '17130000-0000-4000-8000-00000000000{row}',
            '17130000-0000-4000-8000-00000000000{token}', (SELECT updated_at FROM public.voice_notes WHERE id='{note}'))"""

    check_dispatch_race(db, database, claim(3, 5), claim(4, 6), 'voice transcription')


def check_asset_image_ocr_race(db, database):
    db.sql(file=Path(__file__).resolve().parents[2] / 'supabase/tests/fixtures/asset_image_ocr_dispatch.sql',
           database=database)

    def claim(row, token):
        prefix = '17140000-0000-4000-8000-00000000000'
        return f"public.claim_asset_image_ocr('{prefix}{row}','{prefix}{token}','{prefix}2','{prefix}7',1)"

    check_dispatch_race(db, database, claim(3, 5), claim(4, 6), 'image OCR')


def check_dispatch_race(db, database, first_claim, second_claim, label):
    env = {key: value for key, value in os.environ.items() if not key.startswith('PG')}
    env['PGOPTIONS'] = '-c statement_timeout=10000 -c idle_in_transaction_session_timeout=15000'
    with subprocess.Popen(db.command(database), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, text=True, env=env) as first:
        try:
            first.stdin.write(f"BEGIN; SET ROLE service_role; SELECT {first_claim} IS NOT NULL;\n")
            first.stdin.flush()
            if first.stdout.readline().strip() != 't':
                raise AssertionError('first connection did not acquire the dispatch')
            # A lock timeout proves the second worker reached the open transaction.
            db.sql(f"""SET ROLE service_role; SET lock_timeout='250ms';
                DO $$ BEGIN PERFORM {second_claim};
                    RAISE EXCEPTION 'second claim did not wait';
                EXCEPTION WHEN lock_not_available THEN NULL; END $$;""", database=database)
            _, error = first.communicate('COMMIT;\n', timeout=15)
            if first.returncode:
                raise AssertionError(error)
        finally:
            if first.poll() is None:
                first.kill()
                first.communicate()
    result = db.sql(f"SET ROLE service_role; SELECT {second_claim} IS NULL;", database=database)
    if result.strip() != 't':
        raise AssertionError('second worker obtained a dispatch after the first disconnected')
    print(f'PASS concurrent {label} dispatch and worker disconnect', flush=True)
