-- Novel context, as the legacy reader kept it: the characters in a chapter (cultivation, sect, relationship to the
-- protagonist) and where the chapter takes place, built by the model from the chapter and the context before it.
-- A context belongs to the English revision it was read from; a newer revision makes it stale.
create table chapter_contexts (
  chapter_id text primary key references chapters(id) on delete cascade,
  translation_revision_id text references translation_revisions(id) on delete set null,
  context_json text not null check (json_valid(context_json)),
  -- The earlier chapter whose context this one carried forward, or null when it started fresh.
  prior_chapter_number integer,
  generator text not null,
  created_at text not null
);

-- Every character seen so far, merged chapter by chapter, as of the furthest chapter built. Only the characters named in
-- a chapter are sent with it. Kept once per novel: the legacy reader copied it into every chapter (873 MB for one book).
create table novel_context_memory (
  novel_id text primary key references novels(id) on delete cascade,
  chapter_number integer not null check (chapter_number > 0),
  memory_json text not null check (json_valid(memory_json)),
  updated_at text not null
);
