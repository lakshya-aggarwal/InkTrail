import { NotFoundError, ValidationError } from '../domain/errors.js';

export const MAX_STYLE_NOTES_CHARS = 8000;
const MODEL_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,254}$/;

// The parts of a novel's translation profile a reader edits in settings: the Ollama model its chapters are translated
// with (null for the server's default) and the style notes added to every chapter's prompt.
export function createTranslationSettings(database, clock = () => new Date()) {
  const read = database.prepare('select translation_profile_json from novels where id = ?');
  // Read and written in one synchronous call, so a gender list saved elsewhere cannot be lost in between.
  const write = database.prepare('update novels set translation_profile_json = ?, updated_at = ? where id = ?');

  function get(novelId) {
    const row = read.get(novelId);
    if (!row) throw new NotFoundError('novel not found');
    const profile = JSON.parse(row.translation_profile_json);
    return { model: typeof profile.model === 'string' ? profile.model : null, styleNotes: typeof profile.styleNotes === 'string' ? profile.styleNotes : '' };
  }

  return {
    get,

    update(novelId, input) {
      const current = get(novelId);
      const model = input.model === undefined ? current.model : input.model;
      const styleNotes = input.styleNotes === undefined ? current.styleNotes : input.styleNotes;
      if (model !== null && (typeof model !== 'string' || !MODEL_NAME.test(model))) throw new ValidationError('model must be an Ollama model name, or null for the default');
      if (typeof styleNotes !== 'string' || styleNotes.length > MAX_STYLE_NOTES_CHARS) throw new ValidationError(`styleNotes must be text of at most ${MAX_STYLE_NOTES_CHARS} characters`);
      const { model: _model, styleNotes: _notes, ...profile } = JSON.parse(read.get(novelId).translation_profile_json);
      const notes = styleNotes.trim();
      write.run(JSON.stringify({ ...profile, ...(model === null ? {} : { model }), ...(notes ? { styleNotes: notes } : {}) }), clock().toISOString(), novelId);
      return get(novelId);
    }
  };
}
