-- Lets a revision keep what the legacy reader stored beside the text: the English chapter title and
-- per-version provenance (prompt version, legacy cache key, check markers). Additive; old rows keep defaults.
alter table translation_revisions add column translated_title text;
alter table translation_revisions add column meta_json text not null default '{}' check (json_valid(meta_json) and json_type(meta_json) = 'object');
