-- Name learning, as the legacy reader did: after a chapter is translated, the model lists the proper nouns in it that the
-- novel's memory does not have yet, into learned_names (migration 021, which also holds the names imported from the
-- legacy reader), and a reader approves or rejects them in novel settings.

-- Revisions waiting to be read for names. Only revisions InkTrail writes from now on are queued, never a backfill.
create table name_learning_queue (
  translation_revision_id text primary key references translation_revisions(id) on delete cascade,
  novel_id text not null references novels(id) on delete cascade,
  queued_at text not null
);
