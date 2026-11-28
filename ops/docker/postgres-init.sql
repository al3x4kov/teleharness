-- Teleharness Temporal control-plane database initialization (Docker).
-- Combines lib/temporal/ledger.sql, permits.sql, chat-owner.sql and default concurrency limits.

-- FEAT-19.5. Apply in the portal control-plane database.
BEGIN;
CREATE TABLE IF NOT EXISTS temporal_operations (
    tenant_id text NOT NULL,
    logical_run_id text NOT NULL,
    operation_key text NOT NULL,
    claim_token uuid NOT NULL,
    receipt_ref text CHECK (length(receipt_ref) > 0),
    PRIMARY KEY (tenant_id, logical_run_id, operation_key)
);

CREATE OR REPLACE FUNCTION temporal_claim(text, text, text, uuid)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO temporal_operations (tenant_id, logical_run_id, operation_key, claim_token)
    VALUES ($1, $2, $3, $4)
    ON CONFLICT DO NOTHING;
    IF FOUND THEN
        RETURN 'claimed';
    END IF;
    IF EXISTS (SELECT 1 FROM temporal_operations
               WHERE tenant_id = $1 AND logical_run_id = $2 AND operation_key = $3
                 AND receipt_ref IS NOT NULL) THEN
        RETURN 'completed';
    END IF;
    RETURN 'unknown';
END;
$$;

CREATE OR REPLACE FUNCTION temporal_finish(text, text, text, uuid, text)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
    UPDATE temporal_operations SET receipt_ref = $5
    WHERE tenant_id = $1 AND logical_run_id = $2 AND operation_key = $3
      AND claim_token = $4 AND receipt_ref IS NULL AND $5 IS NOT NULL;
    RETURN FOUND;
END;
$$;
COMMIT;

-- TASK-19.8. Concurrency reservation only; an uncertain effect holds its slot.
BEGIN;
CREATE TABLE IF NOT EXISTS temporal_limits (
    scope text NOT NULL CHECK (scope IN ('provider','tenant')),
    identifier text NOT NULL,
    max_active integer NOT NULL CHECK (max_active >= 0),
    PRIMARY KEY (scope, identifier)
);
CREATE TABLE IF NOT EXISTS temporal_permits (
    tenant_id text NOT NULL,
    provider text NOT NULL,
    operation_id text NOT NULL,
    released boolean NOT NULL DEFAULT false,
    PRIMARY KEY (tenant_id, operation_id)
);
CREATE INDEX IF NOT EXISTS temporal_active_provider ON temporal_permits(provider) WHERE NOT released;
CREATE INDEX IF NOT EXISTS temporal_active_tenant ON temporal_permits(tenant_id) WHERE NOT released;

CREATE OR REPLACE FUNCTION temporal_reserve(tenant text, engine text, operation text)
RETURNS boolean LANGUAGE plpgsql STRICT AS $$
DECLARE
    provider_limit integer;
    tenant_limit integer;
BEGIN
    SELECT max_active INTO provider_limit FROM temporal_limits
        WHERE scope='provider' AND identifier=engine FOR UPDATE;
    SELECT max_active INTO tenant_limit FROM temporal_limits
        WHERE scope='tenant' AND identifier=tenant FOR UPDATE;
    -- FEAT-19.16: a user without an explicit row gets the shared default (tenant/'*').
    IF tenant_limit IS NULL THEN
        SELECT max_active INTO tenant_limit FROM temporal_limits
            WHERE scope='tenant' AND identifier='*' FOR UPDATE;
    END IF;
    IF provider_limit IS NULL OR tenant_limit IS NULL THEN RETURN false; END IF;
    IF (SELECT count(*) FROM temporal_permits WHERE provider=engine AND NOT released) >= provider_limit
        OR (SELECT count(*) FROM temporal_permits WHERE tenant_id=tenant AND NOT released) >= tenant_limit
        THEN RETURN false;
    END IF;
    INSERT INTO temporal_permits(tenant_id,provider,operation_id) VALUES(tenant,engine,operation)
        ON CONFLICT DO NOTHING;
    RETURN FOUND;
END;
$$;

-- BUG-252: CREATE OR REPLACE resets SECURITY DEFINER; keep it with the definition
-- (the worker role has no direct UPDATE/SELECT FOR UPDATE on temporal_limits).
ALTER FUNCTION temporal_reserve(text,text,text) SECURITY DEFINER SET search_path TO pg_catalog,public,pg_temp;

CREATE OR REPLACE FUNCTION temporal_release(tenant text, engine text, operation text)
RETURNS boolean LANGUAGE plpgsql STRICT AS $$
BEGIN
    UPDATE temporal_permits SET released=true WHERE tenant_id=tenant AND provider=engine
        AND operation_id=operation AND NOT released;
    RETURN FOUND;
END;
$$;
COMMIT;

-- TASK-19.9. Only the server-side successful creation path registers a chat.
BEGIN;
CREATE TABLE IF NOT EXISTS temporal_chat_owners (
    tenant_id text NOT NULL,
    chat_id text NOT NULL,
    executor text NOT NULL CHECK (executor IN ('legacy', 'temporal')),
    PRIMARY KEY (tenant_id, chat_id)
);

CREATE OR REPLACE FUNCTION temporal_chat_owner(tenant text, chat text)
RETURNS text LANGUAGE sql STABLE STRICT AS $$
    SELECT coalesce((SELECT executor FROM temporal_chat_owners
                     WHERE tenant_id = tenant AND chat_id = chat), 'legacy');
$$;

CREATE OR REPLACE FUNCTION temporal_register_chat(tenant text, chat text, enabled boolean)
RETURNS text LANGUAGE plpgsql STRICT AS $$
BEGIN
    INSERT INTO temporal_chat_owners (tenant_id, chat_id, executor)
    VALUES (tenant, chat, CASE WHEN enabled THEN 'temporal' ELSE 'legacy' END)
    ON CONFLICT DO NOTHING;
    RETURN temporal_chat_owner(tenant, chat);
END;
$$;
COMMIT;

-- Default concurrency limits so model steps work out of the box in Docker.
BEGIN;
INSERT INTO temporal_limits (scope, identifier, max_active) VALUES
  ('provider', 'claude', 4),
  ('provider', 'codex', 4),
  ('provider', 'acp', 4),
  ('provider', 'opencode', 8),
  ('tenant', '*', 4)
ON CONFLICT (scope, identifier) DO NOTHING;
COMMIT;
