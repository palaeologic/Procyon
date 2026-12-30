-- Run once as an administrator. The server's own role needs SELECT, INSERT and DELETE on
-- this table and nothing else.
CREATE TABLE procyon_views (
    id text PRIMARY KEY,
    owner text NOT NULL,          -- digest of issuer and subject
    instructions jsonb NOT NULL,  -- steps to replay: no results, labels, counts or access
    shared boolean NOT NULL,
    saved_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX procyon_views_by_owner ON procyon_views (owner, saved_at DESC);
