-- An English reading site's book (NovelPing) belongs to one novel, so pasting any of its chapter links opens that novel.
create table novel_web_links (
  site text not null check (site = 'novelping'),
  book_url text not null check (length(trim(book_url)) > 0),
  novel_id text not null references novels(id) on delete restrict,
  created_at text not null,
  primary key (site, book_url)
);

-- Chapters whose English-site number is known to match a reader chapter. Their offsets show where later numbers land
-- when the two sites number chapters differently, as the legacy reader's source map did.
create table novel_web_chapter_links (
  novel_id text not null references novels(id) on delete restrict,
  site text not null check (site = 'novelping'),
  web_chapter_number integer not null check (web_chapter_number > 0),
  chapter_id text not null references chapters(id) on delete restrict,
  created_at text not null,
  primary key (novel_id, site, web_chapter_number)
);

create trigger novel_web_chapter_links_same_novel
before insert on novel_web_chapter_links
when not exists (select 1 from chapters where id = new.chapter_id and novel_id = new.novel_id)
begin
  select raise(abort, 'web chapter link must point to a chapter of the same novel');
end;
