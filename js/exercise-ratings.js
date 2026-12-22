import { equipmentAliases, exerciseAliases, exerciseNameKey, normalizeExercise } from './intelligence.js';

export function exerciseRatingKey(exercise, source = null) {
  return JSON.stringify([exerciseNameKey(exercise.name), exercise.kind || 'weight',
    normalizeExercise(exercise.note), equipmentAliases(exercise)[0], ...(typeof source === 'string' && source ? [source] : [])]);
}

export function validateExerciseRatings(value = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Las calificaciones no tienen un formato valido.');
  for (const [key, rating] of Object.entries(value)) {
    let identity;
    try { identity = JSON.parse(key); } catch { throw new Error('Una calificacion no identifica su ejercicio.'); }
    const scoped = Array.isArray(identity) && identity.length === 5 && typeof identity[4] === 'string' && identity[4].trim();
    if (!Array.isArray(identity) || (!scoped && identity.length !== 4) || identity.some(part => typeof part !== 'string') ||
        !identity[0].trim() || !['weight', 'check'].includes(identity[1]) ||
        !Number.isInteger(rating) || rating < (scoped ? 0 : 1) || rating > 5) {
      throw new Error('Cada ejercicio debe tener entre 1 y 5 estrellas.');
    }
  }
  return { ...value };
}

export function ratingKeys(exercise, source = null) {
  const context = [exercise.kind || 'weight', normalizeExercise(exercise.note)];
  const equipment = equipmentAliases(exercise);
  return exerciseAliases(exercise.name).flatMap(name => equipment.map(label =>
    JSON.stringify([name, ...context, label, ...(source ? [source] : [])])));
}

export function ratingEntries(exercise, ratings = {}) {
  if (exercise.ratingSource) {
    const scoped = ratingKeys(exercise, exercise.ratingSource).filter(key => Object.hasOwn(ratings, key));
    if (scoped.length) return scoped.filter(key => ratings[key]).map(key => [key, ratings[key]]);
  }
  return ratingKeys(exercise)
    .filter(key => Object.hasOwn(ratings, key)).map(key => [key, ratings[key]]);
}

export function exerciseRating(exercise, ratings = {}) {
  const values = new Set(ratingEntries(exercise, ratings).map(entry => entry[1]));
  const [value] = values;
  return values.size === 1 && Number.isInteger(value) && value >= 1 && value <= 5 ? value : null;
}

export function pendingRatings(exercises, ratings, previous = {}) {
  const pending = new Set(exercises.filter(item => !ratingEntries(item, ratings).length).map(exerciseRatingKey));
  const skipped = new Set(Array.isArray(previous.skipped) ? previous.skipped.filter(key => pending.has(key)) : []);
  return { remaining: [...pending].filter(key => !skipped.has(key)).concat([...skipped]), skipped: [...skipped] };
}

export function resetSourceRatings(exercises, source, ratings) {
  if (!source || typeof source !== 'string') throw new Error('Selecciona una lista.');
  const next = { ...ratings };
  for (const exercise of exercises) {
    for (const key of ratingKeys(exercise, source)) delete next[key];
    next[exerciseRatingKey(exercise, source)] = 0;
  }
  return validateExerciseRatings(next);
}