-- Only the disposable current-schema runner uses this file. The snapshot has
-- four empty tables. Production has separate receipts for its archived rows.
DO $$
BEGIN
    IF current_database() !~ '^buildos_contract_[0-9a-f]{12}$' THEN
        RAISE EXCEPTION 'Expected a disposable current-schema database';
    END IF;
END;
$$;

CREATE FUNCTION pg_temp.empty_onto_archive_receipt() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    NEW.archive_package := 'current-schema-empty-fixture';
    NEW.row_count := 0;
    NEW.sha256 := encode(sha256(''::bytea), 'hex');
    RETURN NEW;
END;
$$;

CREATE TRIGGER current_schema_empty_onto_receipt
BEFORE INSERT ON private.schema_retirement_archives
FOR EACH ROW WHEN (
    NEW.archive_package = 'onto-schema-2026-12-03T14-06-16Z'
    AND NEW.dataset IN ('onto.actors', 'onto.facet_definitions', 'onto.facet_values', 'onto.templates')
)
EXECUTE FUNCTION pg_temp.empty_onto_archive_receipt();

\ir ../../../migrations/20261203110100_retire_onto_schema_archived_tables.sql

DROP TRIGGER current_schema_empty_onto_receipt ON private.schema_retirement_archives;
