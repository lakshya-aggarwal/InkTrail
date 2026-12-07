-- One row per imported EPUB file, so the same file is never imported twice.
create table epub_imports (
  file_sha256 text primary key check (length(file_sha256) = 64),
  novel_id text not null references novels(id) on delete restrict,
  file_name text not null,
  imported_at text not null
);
