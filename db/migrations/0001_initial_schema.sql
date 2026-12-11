-- 0001_initial_schema.sql
-- This file is NEVER run automatically by CI or agents. A human must apply it
-- manually against a database they choose (e.g. their own Neon branch).
-- Compatible with PostgreSQL 14+.

BEGIN;

CREATE TABLE sources (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug       text NOT NULL UNIQUE,
  name       text NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('arxiv','hn','rss')),
  url        text NOT NULL,
  enabled    boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE sources IS 'Configured content sources (arXiv, Hacker News, RSS feeds).';

CREATE TABLE raw_items (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_id    bigint NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  external_id  text NULL, -- arXiv ID, HN item ID, RSS guid
  url          text NOT NULL,
  title        text NOT NULL,
  excerpt      text NULL,
  authors      text[] NULL,
  published_at timestamptz NULL,
  fetched_at   timestamptz NOT NULL DEFAULT now(),
  raw          jsonb NULL,
  UNIQUE (source_id, url)
);
CREATE UNIQUE INDEX raw_items_source_external_id_key
  ON raw_items (source_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX raw_items_fetched_at_idx ON raw_items (fetched_at);
COMMENT ON TABLE raw_items IS 'Items as fetched from sources, before summarization.';

CREATE TABLE summaries (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  raw_item_id bigint NOT NULL REFERENCES raw_items(id) ON DELETE CASCADE,
  summary     text NOT NULL CHECK (length(btrim(summary)) > 0),
  model       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (raw_item_id, model)
);
CREATE INDEX summaries_created_at_idx ON summaries (created_at);
COMMENT ON TABLE summaries IS 'Generated short summaries of raw items, one per model.';

CREATE TABLE seen_items (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_id     bigint NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  external_id   text NULL,
  url           text NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  posted_at     timestamptz NULL -- set when the item goes out in a digest, so re-posting can be blocked
);
-- NOTE: URLs should be normalized by the ingesters before insert
-- (normalization itself is out of scope for this migration).
-- Global URL dedupe, per PRD ("dedupes by URL").
CREATE UNIQUE INDEX seen_items_url_key ON seen_items (url);
CREATE UNIQUE INDEX seen_items_source_external_id_key
  ON seen_items (source_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX seen_items_first_seen_at_idx ON seen_items (first_seen_at);
COMMENT ON TABLE seen_items IS 'Dedupe ledger of items already seen/posted.';

COMMIT;
