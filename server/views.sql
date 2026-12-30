-- Apply once as an administrator. The application role needs SELECT and INSERT only.
CREATE TABLE procyon_views (
    id text PRIMARY KEY,
    owner_id text NOT NULL,
    instructions jsonb NOT NULL,
    shared boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX procyon_views_by_owner ON procyon_views(owner_id, created_at DESC);
