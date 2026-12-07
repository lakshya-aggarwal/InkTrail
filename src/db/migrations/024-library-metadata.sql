-- Metadata fetching: local cover copies, a review list for unknown site tags, and a lock for hand-edited tags.

create table novel_covers (
  novel_id text primary key references novels(id) on delete restrict,
  content_type text not null check (content_type in ('image/jpeg', 'image/png', 'image/webp')),
  image blob not null,
  source_url text not null,
  fetched_at text not null
);

create table unmapped_tags (
  novel_id text not null references novels(id) on delete restrict,
  alias text not null check (length(trim(alias)) > 0),
  source text not null,
  dismissed integer not null default 0 check (dismissed in (0, 1)),
  created_at text not null,
  primary key (novel_id, alias)
);

alter table library_entries add column tags_locked integer not null default 0 check (tags_locked in (0, 1));

-- Starting vocabulary: each tag with the Chinese and pinyin spellings sites use.
create temp table seed (slug text, name text, kind text, chinese text, other text);
insert into seed values
  ('xuanhuan', 'Xuanhuan', 'genre', '玄幻', null),
  ('xianxia', 'Xianxia', 'genre', '仙侠', null),
  ('wuxia', 'Wuxia', 'genre', '武侠', null),
  ('fantasy', 'Fantasy', 'genre', '奇幻', null),
  ('urban', 'Urban', 'genre', '都市', null),
  ('historical', 'Historical', 'genre', '历史', null),
  ('sci-fi', 'Sci-fi', 'genre', '科幻', 'science fiction'),
  ('game', 'Game', 'genre', '游戏', null),
  ('mystery', 'Mystery', 'genre', '悬疑', null),
  ('military', 'Military', 'genre', '军事', null),
  ('sports', 'Sports', 'genre', '竞技', null),
  ('supernatural', 'Supernatural', 'genre', '灵异', null),
  ('romance', 'Romance', 'genre', '言情', null),
  ('progression', 'Progression', 'tag', '升级', null),
  ('action', 'Action', 'tag', '热血', null),
  ('cultivation', 'Cultivation', 'tag', '修真', '修炼'),
  ('transmigration', 'Transmigration', 'tag', '穿越', null),
  ('rebirth', 'Rebirth', 'tag', '重生', 'reincarnation'),
  ('system', 'System', 'tag', '系统', null);
insert into tags (id, name, kind, created_at)
  select 'tag-' || slug, name, kind, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') from seed where name not in (select name from tags);
insert or ignore into tag_aliases (alias, tag_id) select chinese, tags.id from seed join tags on tags.name = seed.name;
insert or ignore into tag_aliases (alias, tag_id) select other, tags.id from seed join tags on tags.name = seed.name where other is not null;
drop table seed;
