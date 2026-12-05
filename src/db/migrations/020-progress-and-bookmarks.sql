-- Reading position anchors to the SOURCE paragraph (it never changes; translations are revised and repaired).
-- chapter_number stays populated so the current reader keeps working unchanged.

alter table reading_progress add column chapter_id text references chapters(id) on delete restrict;
alter table reading_progress add column source_paragraph integer check (source_paragraph is null or source_paragraph >= 0);

-- Backfill the chapter id for existing progress rows.
update reading_progress
set chapter_id = (
  select chapters.id from chapters
  where chapters.novel_id = reading_progress.novel_id and chapters.chapter_number = reading_progress.chapter_number
);

create table chapter_read_state (
  novel_id text not null references novels(id) on delete restrict,
  chapter_id text not null references chapters(id) on delete restrict,
  read_at text not null,
  primary key (novel_id, chapter_id)
);

create table bookmarks (
  id text primary key,
  novel_id text not null references novels(id) on delete restrict,
  chapter_id text not null references chapters(id) on delete restrict,
  source_paragraph integer not null check (source_paragraph >= 0),
  snippet text not null,
  note text not null default '',
  created_at text not null,
  updated_at text not null
);

create index bookmarks_by_novel on bookmarks (novel_id, created_at, id);
create index bookmarks_by_chapter on bookmarks (chapter_id, source_paragraph);
