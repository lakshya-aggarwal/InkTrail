-- The reader updated reading_progress.chapter_number without chapter_id after 020 backfilled it; resync.
update reading_progress
set chapter_id = (
  select chapters.id from chapters
  where chapters.novel_id = reading_progress.novel_id and chapters.chapter_number = reading_progress.chapter_number
);

-- Imported history has no read rows: take every chapter before the saved position as read, once.
insert or ignore into chapter_read_state (novel_id, chapter_id, read_at)
select p.novel_id, c.id, p.updated_at
from reading_progress p join chapters c on c.novel_id = p.novel_id and c.chapter_number < p.chapter_number;

-- 019 backfilled shelf entries once; novels created since then have none.
insert into library_entries (novel_id, status, added_at)
select id, 'plan_to_read', created_at from novels
where id not in (select novel_id from library_entries);

-- 019 copied these dates before later imports moved the progress.
update library_entries set
  last_opened_at = (select updated_at from reading_progress p where p.novel_id = library_entries.novel_id),
  started_at = coalesce(started_at, (select updated_at from reading_progress p where p.novel_id = library_entries.novel_id))
where exists (select 1 from reading_progress p where p.novel_id = library_entries.novel_id
  and p.updated_at > coalesce(library_entries.last_opened_at, ''));

create trigger library_entry_for_new_novel after insert on novels
begin
  insert into library_entries (novel_id, status, added_at) values (new.id, 'plan_to_read', new.created_at);
end;
