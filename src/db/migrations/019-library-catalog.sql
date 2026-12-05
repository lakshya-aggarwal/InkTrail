-- Library catalog: per-novel language settings, metadata with provenance, controlled tags, shelf state.
-- Additive only: existing rows keep their meaning (every existing novel is a Chinese web novel read in English).

alter table novels add column source_language text not null default 'zh' check (length(trim(source_language)) > 0);
alter table novels add column target_language text not null default 'en' check (length(trim(target_language)) > 0);
alter table novels add column kind text not null default 'web' check (kind in ('web', 'epub'));
alter table novels add column translation_profile_json text not null default '{}' check (json_valid(translation_profile_json) and json_type(translation_profile_json) = 'object');

-- One row per field per source. A locked row is user-owned and must never be overwritten by a fetch.
create table novel_metadata (
  novel_id text not null references novels(id) on delete restrict,
  field text not null check (field in ('title_en', 'title_original', 'author', 'summary_en', 'summary_original', 'status', 'cover_url', 'chapter_count')),
  value text not null,
  source text not null check (length(trim(source)) > 0),
  fetched_at text not null,
  locked integer not null default 0 check (locked in (0, 1)),
  primary key (novel_id, field, source)
);

create index novel_metadata_by_field on novel_metadata (novel_id, field);

create table tags (
  id text primary key,
  name text not null unique check (length(trim(name)) > 0),
  kind text not null check (kind in ('genre', 'tag', 'category')),
  created_at text not null
);

-- Maps site spellings ("玄幻", "Xuanhuan") onto one controlled tag.
create table tag_aliases (
  alias text primary key check (length(trim(alias)) > 0),
  tag_id text not null references tags(id) on delete restrict
);

create table novel_tags (
  novel_id text not null references novels(id) on delete restrict,
  tag_id text not null references tags(id) on delete restrict,
  source text not null check (length(trim(source)) > 0),
  created_at text not null,
  primary key (novel_id, tag_id)
);

create index novel_tags_by_tag on novel_tags (tag_id, novel_id);

create table library_entries (
  novel_id text primary key references novels(id) on delete restrict,
  status text not null default 'plan_to_read' check (status in ('reading', 'completed', 'on_hold', 'dropped', 'plan_to_read')),
  rating integer check (rating is null or (rating >= 1 and rating <= 10)),
  added_at text not null,
  started_at text,
  finished_at text,
  last_opened_at text
);

-- Existing novels join the library: reading when progress exists, otherwise plan to read.
insert into library_entries (novel_id, status, added_at, started_at, last_opened_at)
select
  novels.id,
  case when reading_progress.novel_id is null then 'plan_to_read' else 'reading' end,
  novels.created_at,
  reading_progress.updated_at,
  reading_progress.updated_at
from novels
left join reading_progress on reading_progress.novel_id = novels.id;
