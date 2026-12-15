-- Reader feedback is now checked by the model and stored as corrections and memory, so manual feedback reports are gone.
-- The ownership guards on chapters and translation revisions keep their quality-finding checks without the report table.
drop trigger chapters_novel_ownership_on_update;
drop trigger translation_revisions_chapter_ownership_on_update;

create trigger chapters_novel_ownership_on_update
before update of novel_id on chapters
for each row when new.novel_id <> old.novel_id and exists (
  select 1
  from translation_quality_findings
  join translation_revisions on translation_revisions.id = translation_quality_findings.translation_revision_id
  where translation_revisions.chapter_id = old.id
)
begin
  select raise(abort, 'chapter novel cannot change while translation consistency records exist');
end;

create trigger translation_revisions_chapter_ownership_on_update
before update of chapter_id on translation_revisions
for each row when new.chapter_id <> old.chapter_id
  and exists (select 1 from translation_quality_findings where translation_revision_id = old.id)
begin
  select raise(abort, 'translation revision chapter cannot change while translation consistency records exist');
end;

drop table feedback_reports;
