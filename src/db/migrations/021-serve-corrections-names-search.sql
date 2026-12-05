-- Tables for the legacy-parity pieces: serve-time corrections, learned names, and catalog search.

-- Corrections are applied when a chapter is served or exported and are never stored in the text,
-- so fixing or removing a rule fixes every chapter. unless_text guards against over-matching.
create table corrections (
  id text primary key,
  novel_id text not null references novels(id) on delete restrict,
  source_term text,
  from_text text not null check (length(from_text) > 0),
  to_text text not null,
  unless_text text,
  origin text not null check (origin in ('manual', 'learned', 'feedback', 'legacy')),
  created_at text not null
);

create index corrections_by_novel on corrections (novel_id, origin);

create table learned_names (
  novel_id text not null references novels(id) on delete restrict,
  source text not null,
  translation text not null,
  type text not null default 'name',
  gender text not null default '',
  suggested text not null default '',
  chapters_json text not null default '[]' check (json_valid(chapters_json) and json_type(chapters_json) = 'array'),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  first_seen text not null,
  last_seen text not null,
  primary key (novel_id, source, translation)
);

create index learned_names_by_status on learned_names (novel_id, status);

-- Catalog search over title, original title, author, summary and tags. Filled by the library service, not by triggers,
-- because its text comes from several tables. Chapter full-text search is a later, separately measured phase.
create virtual table novel_search using fts5(
  novel_id unindexed,
  title,
  title_original,
  author,
  summary,
  tags,
  tokenize = 'porter unicode61'
);
