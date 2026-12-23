-- Least-privilege runtime role for archway.kb.v1. Run after 0001_kb_core.sql,
-- as the schema owner. Safe to re-run.
--
-- kb_app is a NOLOGIN group role. Give each service its own login role that
-- inherits it, with the password set out of band, never in this file:
--   CREATE ROLE kb_runtime LOGIN NOSUPERUSER NOBYPASSRLS INHERIT IN ROLE kb_app;
-- Each transaction must then run SET LOCAL app.org_id = '<org uuid>'.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kb_app') THEN
    CREATE ROLE kb_app NOLOGIN;
  END IF;
END
$$;
ALTER ROLE kb_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;

GRANT USAGE ON SCHEMA kb TO kb_app;
GRANT EXECUTE ON FUNCTION kb.current_org_id(), kb.pod_kind(text), kb.pod_link_allowed(text, text),
  kb.pod_uris_valid(text[]), kb.ingest_violation(text), kb.edges_derive_src_uri() TO kb_app;

-- Pods are provisioned by the schema owner; the runtime only reads them.
GRANT SELECT ON kb.kb_pods TO kb_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON kb.kb_law_documents, kb.kb_law_chunks, kb.kb_edges TO kb_app;
GRANT SELECT, INSERT, UPDATE ON kb.kb_proposals TO kb_app;
-- Append-only: quarantine rows, retrieval events and hydrations are never rewritten.
GRANT SELECT, INSERT ON kb.kb_ingest_quarantine, kb.kb_retrieval_events, kb.kb_hydrations TO kb_app;
