-- Full-text search over chapters as the reader shows them. The index keeps words only (no copy of the text);
-- triggers queue what changed, in the same transaction, and the app indexes the queue in the background.

create table chapter_search_map (
  id integer primary key,
  chapter_id text not null unique references chapters(id) on delete cascade,
  novel_id text not null
);
create virtual table chapter_search using fts5(title, body, content='', contentless_delete=1, tokenize='porter unicode61 remove_diacritics 2');

create table chapter_search_queue (chapter_id text primary key);
-- A changed correction or glossary term affects every chapter of its novel.
create table chapter_search_stale_novels (novel_id text primary key);

-- Not "insert or ignore": the outer statement's conflict rule would override it inside a trigger.
create trigger chapter_search_new_chapter after insert on chapters begin
  insert into chapter_search_queue select new.id where not exists (select 1 from chapter_search_queue where chapter_id = new.id);
end;
create trigger chapter_search_changed_chapter after update of title, original_text on chapters begin
  insert into chapter_search_queue select new.id where not exists (select 1 from chapter_search_queue where chapter_id = new.id);
end;
create trigger chapter_search_new_revision after insert on translation_revisions begin
  insert into chapter_search_queue select new.chapter_id where not exists (select 1 from chapter_search_queue where chapter_id = new.chapter_id);
end;
create trigger chapter_search_rule_added after insert on corrections begin
  insert into chapter_search_stale_novels select new.novel_id where not exists (select 1 from chapter_search_stale_novels where novel_id = new.novel_id);
end;
create trigger chapter_search_rule_changed after update on corrections begin
  insert into chapter_search_stale_novels select new.novel_id where not exists (select 1 from chapter_search_stale_novels where novel_id = new.novel_id);
end;
create trigger chapter_search_rule_removed after delete on corrections begin
  insert into chapter_search_stale_novels select old.novel_id where not exists (select 1 from chapter_search_stale_novels where novel_id = old.novel_id);
end;
create trigger chapter_search_term_added after insert on memory_entries begin
  insert into chapter_search_stale_novels select new.novel_id where not exists (select 1 from chapter_search_stale_novels where novel_id = new.novel_id);
end;
create trigger chapter_search_term_changed after update on memory_entries begin
  insert into chapter_search_stale_novels select new.novel_id where not exists (select 1 from chapter_search_stale_novels where novel_id = new.novel_id);
end;
create trigger chapter_search_term_removed after delete on memory_entries begin
  insert into chapter_search_stale_novels select old.novel_id where not exists (select 1 from chapter_search_stale_novels where novel_id = old.novel_id);
end;

insert into chapter_search_queue select id from chapters;
