CREATE TABLE sessions (
    token_hash BYTEA PRIMARY KEY, -- a stolen database does not give working tokens
    user_id    UUID NOT NULL,
    role       TEXT NOT NULL CHECK (role IN ('customer', 'operator')),
    expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX sessions_expires ON sessions (expires_at);
