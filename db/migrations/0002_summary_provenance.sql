-- 0002_summary_provenance.sql
-- This file is NEVER run automatically by CI or agents. A human must apply it
-- manually against a database they choose (e.g. their own Neon branch).
-- Compatible with PostgreSQL 14+.
--
-- Adds provenance columns to `summaries`: the human-readable title and the link
-- of the raw item each summary was generated from, copied verbatim from
-- `raw_items` at insert time. They are ground truth, never model output, so a
-- generated summary can always be checked against what it claims to describe
-- (PRD risk: "a cheap model may produce low-quality or occasionally wrong
-- summaries — mitigate by keeping summaries factual and short").
--
-- Copied rather than joined so the digest formatter and any later consumer can
-- read a summary row on its own. `raw_item_id` remains the authoritative link.

BEGIN;

ALTER TABLE summaries
  ADD COLUMN source_title text NOT NULL,
  ADD COLUMN source_url   text NOT NULL;

COMMENT ON COLUMN summaries.source_title IS
  'Title of the raw item this summary was generated from (copied from raw_items.title at insert time, ground truth — never model output).';
COMMENT ON COLUMN summaries.source_url IS
  'URL of the raw item this summary was generated from (copied from raw_items.url at insert time, ground truth — never model output).';

COMMIT;
