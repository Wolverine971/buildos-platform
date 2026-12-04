-- pgjwt is unused by BuildOS and blocks the hosted Postgres upgrade check.
-- RESTRICT makes a newly registered dependency abort the removal.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DROP EXTENSION IF EXISTS pgjwt RESTRICT;

COMMIT;
