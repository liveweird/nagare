-- Frozen schema revision 11 from v0.13.0. DDL comes from that tag and ledger
-- rows come from running that build against a disposable PostgreSQL database.
-- Keep this historical fixture independent of later schema.blood changes.
BEGIN;
SET LOCAL TIME ZONE 'UTC';

CREATE TABLE projects (
    id BIGSERIAL PRIMARY KEY,
    slug VARCHAR(63) NOT NULL UNIQUE,
    name VARCHAR(120) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE cards (
    id BIGSERIAL PRIMARY KEY,
    project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title VARCHAR(240) NOT NULL,
    lane VARCHAR(100) NOT NULL DEFAULT 'General',
    status VARCHAR(20) NOT NULL CHECK (status IN ('new', 'accepted', 'ready', 'in_progress', 'on_hold', 'releasing', 'done')),
    rank BIGINT NOT NULL,
    version BIGINT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    status_since TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX cards_board_order ON cards(project_id, status, rank, id);

CREATE TABLE attention_requests (
    id BIGSERIAL PRIMARY KEY,
    card_id BIGINT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    question VARCHAR(4000) NOT NULL,
    blocking BOOLEAN NOT NULL,
    requested_by VARCHAR(10) NOT NULL CHECK (requested_by IN ('owner', 'agent')),
    requested_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    resolved_by VARCHAR(10) CHECK (resolved_by IN ('owner', 'agent')),
    answer VARCHAR(4000),
    resolved_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX one_open_attention_per_card ON attention_requests(card_id) WHERE resolved_at IS NULL;

CREATE TABLE card_events (
    id BIGSERIAL PRIMARY KEY,
    card_id BIGINT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    kind VARCHAR(30) NOT NULL,
    actor VARCHAR(10) NOT NULL CHECK (actor IN ('owner', 'agent')),
    detail VARCHAR(4000) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX card_events_timeline ON card_events(card_id, id);

ALTER TABLE cards ADD COLUMN description TEXT NOT NULL DEFAULT '';
ALTER TABLE cards ADD COLUMN tags JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE cards ADD CONSTRAINT cards_tags_array CHECK (jsonb_typeof(tags) = 'array');

CREATE TABLE card_comments (
    id BIGSERIAL PRIMARY KEY,
    card_id BIGINT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
    author VARCHAR(10) NOT NULL CHECK (author IN ('owner', 'agent')),
    request_id VARCHAR(80) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (card_id, author, request_id)
);
CREATE INDEX card_comments_timeline ON card_comments(card_id, id);

ALTER TABLE cards ADD COLUMN archived_at TIMESTAMPTZ;
CREATE INDEX cards_active_board_order ON cards(project_id, status, rank, id) WHERE archived_at IS NULL;
CREATE INDEX cards_archive_listing ON cards(project_id, archived_at DESC, id DESC) WHERE archived_at IS NOT NULL;

CREATE TABLE markdown_imports (
    id BIGSERIAL PRIMARY KEY,
    project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    request_id VARCHAR(80) NOT NULL,
    source_sha256 BYTEA NOT NULL,
    candidates JSONB NOT NULL CHECK (jsonb_typeof(candidates) = 'array'),
    card_ids JSONB NOT NULL CHECK (jsonb_typeof(card_ids) = 'array'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (project_id, request_id)
);

CREATE TABLE project_agent_tokens (
    id BIGSERIAL PRIMARY KEY,
    project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    label VARCHAR(80) NOT NULL CHECK (char_length(label) BETWEEN 1 AND 80),
    token_digest CHAR(64) NOT NULL CHECK (token_digest ~ '^[0-9a-f]{64}$'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    revoked_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX project_agent_tokens_digest ON project_agent_tokens(token_digest);
CREATE INDEX project_agent_tokens_project_listing
    ON project_agent_tokens(project_id, id);

ALTER TABLE projects ADD COLUMN lane_order JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE projects ADD CONSTRAINT project_lane_order_array CHECK (jsonb_typeof(lane_order) = 'array');

ALTER TABLE card_events ALTER COLUMN card_id DROP NOT NULL;
ALTER TABLE card_events ADD COLUMN project_id BIGINT REFERENCES projects(id) ON DELETE CASCADE;
ALTER TABLE card_events ADD CONSTRAINT card_event_has_one_subject CHECK ((card_id IS NULL) <> (project_id IS NULL));
CREATE INDEX card_events_project_timeline ON card_events(project_id, id) WHERE project_id IS NOT NULL;

CREATE TABLE card_parent (
    child_id BIGINT PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,
    parent_id BIGINT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    CHECK (child_id <> parent_id)
);
CREATE INDEX card_parent_parent ON card_parent(parent_id, child_id);
CREATE TABLE card_prerequisites (
    card_id BIGINT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    prerequisite_id BIGINT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    PRIMARY KEY (card_id, prerequisite_id),
    CHECK (card_id <> prerequisite_id)
);
CREATE INDEX card_prerequisites_reverse ON card_prerequisites(prerequisite_id, card_id);
CREATE TABLE card_checklist (
    id BIGSERIAL PRIMARY KEY,
    card_id BIGINT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    text VARCHAR(200) NOT NULL CHECK (char_length(text) BETWEEN 1 AND 200 AND text !~ '[\r\n]'),
    checked BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX card_checklist_order ON card_checklist(card_id, id);

ALTER TABLE cards ADD COLUMN external_id VARCHAR(200);
ALTER TABLE cards ADD CONSTRAINT cards_external_id_nonempty CHECK (external_id <> '');
CREATE UNIQUE INDEX cards_project_external_id ON cards(project_id, external_id) WHERE external_id IS NOT NULL;

ALTER TABLE card_prerequisites ADD COLUMN blocking BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE card_checklist ADD COLUMN depth SMALLINT NOT NULL DEFAULT 0 CHECK (depth BETWEEN 0 AND 8);

CREATE TABLE structured_imports (
    project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    request_id VARCHAR(80) NOT NULL,
    payload JSONB NOT NULL,
    card_ids JSONB NOT NULL CHECK (jsonb_typeof(card_ids) = 'array'),
    PRIMARY KEY (project_id, request_id)
);

ALTER TABLE cards DROP CONSTRAINT cards_status_check;
ALTER TABLE cards ADD CONSTRAINT cards_status_check
    CHECK (status IN ('new', 'accepted', 'ready', 'in_progress', 'on_hold', 'feedback', 'releasing', 'done'));

-- Release now requires owner approval. Same-status reorders do not grant it.
UPDATE cards AS c
SET status = 'feedback', status_since = CURRENT_TIMESTAMP,
    version = c.version + 1, updated_at = GREATEST(c.updated_at, CURRENT_TIMESTAMP)
WHERE c.status = 'releasing' AND (
    SELECT e.actor FROM card_events AS e
    WHERE e.card_id = c.id AND (
        (e.kind = 'moved' AND split_part(e.detail, '->', 2) = 'releasing'
            AND split_part(e.detail, '->', 1) <> 'releasing')
        OR (e.kind = 'created' AND e.detail = 'releasing')
    )
    ORDER BY e.id DESC LIMIT 1
) IS DISTINCT FROM 'owner';

CREATE TABLE card_agent_runs (
    card_id BIGINT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    run_id VARCHAR(80) NOT NULL,
    client TEXT NOT NULL CHECK (client IN ('claude_code', 'codex', 'other')),
    sequence BIGINT NOT NULL CHECK (sequence BETWEEN 1 AND 2147483647),
    state TEXT NOT NULL CHECK (state IN ('active', 'idle', 'finished')),
    estimate_minutes JSONB NOT NULL,
    usage JSONB NOT NULL CHECK (jsonb_typeof(usage) = 'array'),
    started_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (card_id, run_id)
);

CREATE TABLE schema_migrations (
    version BIGINT PRIMARY KEY,
    name TEXT NOT NULL,
    checksum TEXT NOT NULL
);
INSERT INTO schema_migrations (version, name, checksum) VALUES
    (1, 'initial_board', '5fece1eceb07f7d22860e3df51025c11a3a04463e2e400cbdc48b814981c765d'),
    (2, 'card_details', '8b3c44120402aecfae35f8cffbf44d199e596479f5d2cd66d58cf94dd21ed037'),
    (3, 'card_comments', '12a2c1633e26d6ccbe9108ae5202795e5e49d64f5ecda1662d86ae7ab3ced1dc'),
    (4, 'card_archive', '597180673a6ca4ffd2c36ac63c195cac8b89dee6ad0a30a9e0cfa7043a9457c6'),
    (5, 'markdown_imports', '35c6107171b60321cc6c22f1c42edf0de949fda4950b1852fe0a47ef44be1ad4'),
    (6, 'project_agent_tokens', '8d80e0f1c171739771b83ed05df611aef56c2942ed1d247d8a7e2f2e2b904cb9'),
    (7, 'project_lane_order', 'a216e9974b9711f3d91b461ec0ba121008af99141c65faeec6265b69873b925d'),
    (8, 'card_relationships_checklist', '815c624be96eb5056693991f634239bb41dfcd2fba0419d5d3c32668d93111a5'),
    (9, 'project_portability', '586fc5f909cdddbcba53c082a31bfd039d221d2d578b74d7b419989237b80f09'),
    (10, 'feedback_status', '6eb7f0cf909f8107579b28efd1a7197299021a2ce55ffcf18609b30525aef855'),
    (11, 'agent_runs', '58b8db2b3385e3d2d026dad015ce07f74088adc72c3ad030cf533b29cf314742');

-- Synthetic populated board with deterministic IDs and historical timestamps.
INSERT INTO projects (slug, name, lane_order) VALUES
    ('migration-fixture', 'Migration fixture', '["Delivery","Planning"]');

INSERT INTO cards (project_id, title, lane, status, rank, version, created_at, status_since,
                   updated_at, description, tags, external_id, archived_at)
VALUES
    (1, 'Plan the upgrade', 'Planning', 'accepted', 10, 4,
     '2026-12-29 12:00Z', '2026-12-29 12:00Z', '2026-12-29 12:00Z',
     'Plan the recovery path.', '["database"]', NULL, NULL),
    (1, 'Verify the upgrade', 'Delivery', 'in_progress', 20, 7,
     '2026-12-29 12:00Z', '2026-12-29 13:00Z', '2026-12-29 14:00Z',
     'Check the migrated board.', '["database","verification"]', 'fixture:upgrade-2', NULL),
    (1, 'Prepare the backup', 'Delivery', 'done', 30, 5,
     '2026-12-28 12:00Z', '2026-12-28 13:00Z', '2026-12-28 14:00Z',
     'Keep the original data.', '["database"]', NULL, '2026-12-28 14:00Z');

INSERT INTO card_events (card_id, kind, actor, detail, created_at) VALUES
    (1, 'created', 'owner', 'accepted', '2026-12-29 12:00Z'),
    (2, 'created', 'owner', 'ready', '2026-12-29 12:00Z'),
    (2, 'moved', 'agent', 'ready->in_progress', '2026-12-29 13:00Z'),
    (3, 'created', 'owner', 'ready', '2026-12-28 12:00Z'),
    (3, 'moved', 'owner', 'ready->done', '2026-12-28 13:00Z');

INSERT INTO card_parent (child_id, parent_id) VALUES (2, 1);
INSERT INTO card_prerequisites (card_id, prerequisite_id, blocking) VALUES (2, 3, TRUE);
INSERT INTO card_checklist (card_id, text, checked) VALUES (2, 'Compare the recovered board', TRUE);
INSERT INTO card_comments (card_id, body, author, request_id, created_at) VALUES
    (2, 'Preserve the verification history.', 'owner', 'fixture-comment', '2026-12-29 14:00Z');

INSERT INTO card_agent_runs
    (card_id, run_id, client, sequence, state, estimate_minutes, usage, started_at, updated_at)
VALUES
    (2, 'fixture-run', 'codex', 2, 'finished', '{"min":5,"max":10}',
     '[{"model":null,"inputTokens":120,"outputTokens":25}]', '2026-12-29 13:00Z', '2026-12-29 14:00Z');

COMMIT;
