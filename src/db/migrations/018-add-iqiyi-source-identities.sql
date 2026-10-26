drop trigger novel_sources_reject_foreign_kujiang_source_identity;
drop trigger source_identities_reject_foreign_kujiang_novel_source;
drop trigger novel_sources_reject_foreign_kujiang_source_identity_update;
drop trigger source_identities_reject_foreign_kujiang_novel_source_update;
drop trigger source_identities_max_four_on_insert;
drop trigger source_identities_max_four_on_novel_update;
drop index source_identities_by_novel;

create table source_identities_next (
  id text primary key,
  novel_id text not null references novels(id) on delete restrict,
  site text not null check (site in ('kujiang', 'iqiyi')),
  canonical_book_url text not null unique,
  novel_title text not null check (length(trim(novel_title)) > 0),
  novel_title_aliases_json text not null check (json_valid(novel_title_aliases_json) and json_type(novel_title_aliases_json) = 'array'),
  author text,
  author_aliases_json text not null check (json_valid(author_aliases_json) and json_type(author_aliases_json) = 'array'),
  chapter_title_aliases_json text not null check (json_valid(chapter_title_aliases_json) and json_type(chapter_title_aliases_json) = 'object'),
  created_at text not null
);

insert into source_identities_next select * from source_identities;
drop table source_identities;
alter table source_identities_next rename to source_identities;
create index source_identities_by_novel on source_identities(novel_id, created_at, id);

create trigger source_identities_max_four_on_insert
before insert on source_identities
when (select count(*) from source_identities where novel_id = new.novel_id) >= 4
begin
  select raise(abort, 'source identity limit reached');
end;

create trigger source_identities_max_four_on_novel_update
before update of novel_id on source_identities
when new.novel_id <> old.novel_id
  and (select count(*) from source_identities where novel_id = new.novel_id) >= 4
begin
  select raise(abort, 'source identity limit reached');
end;

create trigger novel_sources_reject_foreign_source_identity
before insert on novel_sources
when new.site in ('kujiang', 'iqiyi') and exists (
  select 1 from source_identities
  where site = new.site and canonical_book_url = new.normalized_url and novel_id <> new.novel_id
)
begin
  select raise(abort, 'source identity belongs to another novel');
end;

create trigger source_identities_reject_foreign_novel_source
before insert on source_identities
when new.site in ('kujiang', 'iqiyi') and exists (
  select 1 from novel_sources
  where site = new.site and normalized_url = new.canonical_book_url and novel_id <> new.novel_id
)
begin
  select raise(abort, 'source already belongs to another novel');
end;

create trigger novel_sources_reject_foreign_source_identity_update
before update of novel_id, site, normalized_url on novel_sources
when new.site in ('kujiang', 'iqiyi') and exists (
  select 1 from source_identities
  where site = new.site and canonical_book_url = new.normalized_url and novel_id <> new.novel_id
)
begin
  select raise(abort, 'source identity belongs to another novel');
end;

create trigger source_identities_reject_foreign_novel_source_update
before update of novel_id, site, canonical_book_url on source_identities
when new.site in ('kujiang', 'iqiyi') and exists (
  select 1 from novel_sources
  where site = new.site and normalized_url = new.canonical_book_url and novel_id <> new.novel_id
)
begin
  select raise(abort, 'source already belongs to another novel');
end;
