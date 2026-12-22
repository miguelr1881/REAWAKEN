import { backupActiveRoutines } from './backup.js';
import { trainingPreferences, validateTrainingPreferences } from './training-preferences.js';
import { validatePersonalProfile } from './profile.js';
import { exerciseRating, exerciseRatingKey, ratingEntries, ratingKeys, validateExerciseRatings } from './exercise-ratings.js';
import { autoFinishSession } from './session-history.js';

// El identificador se mantiene desde la primera versión: cambiarlo borraría los datos guardados.
const DB_NAME = 'gymtrack';
const DB_VERSION = 4;
const STORE_SESSIONS = 'sessions';
const STORE_META = 'meta';
const STORE_MEASURES = 'measures';
const STORE_ROUTINES = 'routines';
const STORE_EXERCISES = 'exercises';

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  const opening = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
        const s = db.createObjectStore(STORE_SESSIONS, { keyPath: 'id' });
        s.createIndex('byDate', 'startedAt');
        s.createIndex('byDay', 'dayId');
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_MEASURES)) {
        const m = db.createObjectStore(STORE_MEASURES, { keyPath: 'id' });
        m.createIndex('byDate', 'at');
      }
      if (!db.objectStoreNames.contains(STORE_ROUTINES)) {
        db.createObjectStore(STORE_ROUTINES, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_EXERCISES)) {
        db.createObjectStore(STORE_EXERCISES, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => {
      const connection = req.result;
      const release = () => { if (dbPromise === opening) dbPromise = null; };
      connection.onversionchange = () => { connection.close(); release(); };
      connection.onclose = release;
      resolve(connection);
    };
    req.onerror = () => reject(req.error);
  }).catch(error => {
    if (dbPromise === opening) dbPromise = null;
    throw error;
  });
  dbPromise = opening;
  return dbPromise;
}

function tx(store, mode, fn) {
  return openDB().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

/** Marca de tiempo de la última escritura: es lo que resuelve conflictos al sincronizar. */
function stamp(record) {
  return { ...record, updatedAt: Date.now() };
}

/**
 * Borrado lógico: se conserva la fila con `deletedAt` para que el borrado viaje
 * a los demás dispositivos. Si se borrara de verdad, la siguiente sincronización
 * la volvería a bajar del servidor.
 */
async function softDelete(store, id) {
  const connection = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = connection.transaction(store, 'readwrite');
    const records = transaction.objectStore(store);
    let result, failure;
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () => reject(failure || transaction.error || new Error('No se pudo eliminar el registro.'));
    transaction.onerror = () => { failure ||= transaction.error; };
    const request = records.get(id);
    request.onsuccess = () => {
      try {
        if (!request.result || request.result.deletedAt) return;
        result = stamp({ ...request.result, deletedAt: Date.now() });
        records.put(result);
      } catch (error) { failure = error; transaction.abort(); }
    };
  });
}

async function softDeleteAll(store) {
  const all = (await tx(store, 'readonly', s => s.getAll())) || [];
  for (const rec of all) {
    if (!rec.deletedAt) await tx(store, 'readwrite', s => s.put(stamp({ ...rec, deletedAt: Date.now() })));
  }
}

export const db = {
  applyAccountData: async (expected, payload, owner, revision, previous) => {
    const connection = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = connection.transaction([STORE_META, STORE_EXERCISES], 'readwrite');
      const meta = transaction.objectStore(STORE_META);
      const exercises = transaction.objectStore(STORE_EXERCISES);
      const records = exercises.getAll();
      const keys = ['trainingPreferences', 'personalProfile', 'theme', 'multimediaAudio'];
      const fields = keys.map(key => meta.get(key));
      const account = meta.get('syncDataOwner');
      const baseline = meta.get('accountDataSync');
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error || new Error('Los datos cambiaron durante el respaldo. Vuelve a sincronizar.'));
      baseline.onsuccess = () => {
        if (account.result?.value !== owner || baseline.result?.value?.revision !== previous ||
            JSON.stringify(records.result) !== JSON.stringify(expected.exercises) ||
            fields.some((field, index) => JSON.stringify(field.result?.value) !== JSON.stringify(expected[keys[index]]))) {
          transaction.abort();
          return;
        }
        for (const record of payload.exercises) exercises.put(record);
        for (const key of keys) if (payload[key] !== undefined) meta.put({ key, value: payload[key] });
        meta.put({ key: 'accountDataSync', value: { owner, revision, payload } });
      };
    });
  },

  replaceRatings: async (expected, next, syncState = null) => {
    const value = validateExerciseRatings(next);
    const connection = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = connection.transaction(STORE_META, 'readwrite');
      const store = transaction.objectStore(STORE_META);
      const ratings = store.get('exerciseRatings');
      const owner = store.get('syncDataOwner');
      const baseline = store.get('ratingsSync');
      transaction.oncomplete = () => resolve(value);
      transaction.onabort = () => reject(transaction.error || new Error('Las valoraciones cambiaron. Vuelve a abrir la lista.'));
      baseline.onsuccess = () => {
        if (JSON.stringify(ratings.result?.value ?? {}) !== JSON.stringify(expected) ||
            (syncState && (owner.result?.value !== syncState.owner || baseline.result?.value?.revision !== syncState.previous))) {
          transaction.abort();
          return;
        }
        store.put({ key: 'exerciseRatings', value });
        if (syncState) store.put({ key: 'ratingsSync', value: { owner: syncState.owner, revision: syncState.revision, ratings: value } });
      };
    });
  },

  updateExerciseRating: async (exercise, rating, expectedRating = null, expectedEntries = []) => {
    const key = exerciseRatingKey(exercise);
    validateExerciseRatings({ [key]: rating === null ? 1 : rating });
    const connection = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = connection.transaction(STORE_META, 'readwrite');
      const store = transaction.objectStore(STORE_META);
      let failure, result;
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(failure || transaction.error || new Error('No se pudo guardar la calificacion.'));
      transaction.onerror = () => { failure ||= transaction.error; };
      const request = store.get('exerciseRatings');
      request.onsuccess = () => {
        try {
          result = validateExerciseRatings(request.result?.value);
          const entries = ratingEntries(exercise, result);
          if (exerciseRating(exercise, result) !== expectedRating || (expectedRating === null && JSON.stringify(entries) !== JSON.stringify(expectedEntries))) {
            throw new Error('La calificacion cambio en otra ventana. Vuelve a abrir la lista.');
          }
          const scoped = exercise.ratingSource && ratingKeys(exercise, exercise.ratingSource);
          if (scoped && scoped.some(alias => Object.hasOwn(result, alias))) {
            for (const alias of scoped) delete result[alias];
            result[exerciseRatingKey(exercise, exercise.ratingSource)] = rating ?? 0;
          } else {
            for (const [alias] of entries) delete result[alias];
            if (rating !== null) result[key] = rating;
          }
          store.put({ key: 'exerciseRatings', value: result });
        } catch (error) {
          failure = error;
          transaction.abort();
        }
      };
    });
  },

  savePersonalProfile: async (profile, { routineId, expectedRoutine, expectedProfile }) => {
    const updated = validatePersonalProfile(profile);
    const connection = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = connection.transaction([STORE_ROUTINES, STORE_META], 'readwrite');
      let failure, loaded = 0;
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(failure || transaction.error || new Error('No se pudo guardar el perfil.'));
      transaction.onerror = () => { failure ||= transaction.error; };
      const routines = transaction.objectStore(STORE_ROUTINES).getAll();
      const personal = transaction.objectStore(STORE_META).get('personalProfile');
      const commit = () => {
        if (++loaded !== 2) return;
        try {
          const active = backupActiveRoutines(routines.result, []);
          const target = active[0];
          if (active.length > 1 || (target?.id || null) !== routineId ||
              (target ? JSON.stringify(target) : null) !== expectedRoutine ||
              JSON.stringify(personal.result?.value) !== JSON.stringify(expectedProfile)) {
            throw new Error('El perfil o la rutina cambió en otra ventana. Vuelve a abrir el formulario.');
          }
          transaction.objectStore(STORE_META).put({ key: 'personalProfile', value: { ...personal.result?.value, ...updated } });
          if (target) transaction.objectStore(STORE_ROUTINES).put(stamp({ ...target, profile: { ...target.profile, ...updated } }));
        } catch (error) {
          failure = error;
          transaction.abort();
        }
      };
      routines.onsuccess = personal.onsuccess = commit;
    });
  },

  updateSession: async (expected, update, { restoreDeleted = false } = {}) => {
    const connection = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = connection.transaction(STORE_SESSIONS, 'readwrite');
      const store = transaction.objectStore(STORE_SESSIONS);
      let failure;
      let result;
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(failure || transaction.error || new Error('No se pudo guardar el entrenamiento.'));
      transaction.onerror = () => { failure ||= transaction.error; };
      const request = store.get(expected.id);
      request.onsuccess = () => {
        try {
          const current = request.result;
          if (!current || (restoreDeleted ? !current.deletedAt : current.deletedAt) || !current.finishedAt || JSON.stringify(current) !== JSON.stringify(expected)) {
            const error = new Error('Este entrenamiento cambió en otra ventana o ya no está disponible. Vuelve a abrirlo antes de corregirlo.');
            error.name = 'SessionConflictError';
            throw error;
          }
          const updated = update(current);
          if (!updated || typeof updated.then === 'function' || updated.id !== current.id) {
            throw new Error('La corrección debe conservar el entrenamiento original.');
          }
          result = stamp(updated);
          store.put(result);
        } catch (error) {
          failure = error;
          transaction.abort();
        }
      };
    });
  },

  updateRoutineLibrary: async (update) => {
    const connection = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = connection.transaction([STORE_ROUTINES, STORE_SESSIONS, STORE_EXERCISES, STORE_META], 'readwrite');
      let failure;
      let result;
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(failure || transaction.error || new Error('No se pudo guardar la biblioteca.'));
      transaction.onerror = () => { failure ||= transaction.error; };
      const current = {};
      const stores = [STORE_ROUTINES, STORE_SESSIONS, STORE_EXERCISES];
      const sources = [...stores, 'personalProfile'];
      for (const store of sources) {
        const request = store === 'personalProfile' ? transaction.objectStore(STORE_META).get('personalProfile') : transaction.objectStore(store).getAll();
        request.onsuccess = () => {
          current[store] = store === 'personalProfile' ? request.result?.value : request.result;
          if (Object.keys(current).length !== sources.length) return;
          try {
            const changes = update(current);
            if (!changes || typeof changes.then === 'function') throw new Error('La actualizacion debe ser sincrona.');
            result = changes.result;
            const updatedAt = Date.now();
            for (const name of stores) {
              for (const record of changes[name] || []) transaction.objectStore(name).put({ ...record, updatedAt });
            }
          } catch (error) {
            failure = error;
            transaction.abort();
          }
        };
      }
    });
  },

  restoreBackup: async ({ sessions = [], measures = [], routines = [], exercises = [], preferences, personalProfile, exerciseRatings }, { activeRoutineId = null, expectedRoutines, expectedState } = {}) => {
    if (preferences !== undefined) validateTrainingPreferences(preferences);
    if (personalProfile !== undefined) validatePersonalProfile(personalProfile);
    if (exerciseRatings !== undefined) validateExerciseRatings(exerciseRatings);
    const connection = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = connection.transaction([STORE_SESSIONS, STORE_MEASURES, STORE_ROUTINES, STORE_EXERCISES, STORE_META], 'readwrite');
      let failure;
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(failure || transaction.error || new Error('No se pudo completar la restauracion'));
      transaction.onerror = () => { failure ||= transaction.error; };
      const existing = transaction.objectStore(STORE_SESSIONS).getAll();
      const library = transaction.objectStore(STORE_ROUTINES).getAll();
      const currentPreferences = transaction.objectStore(STORE_META).get('trainingPreferences');
      const currentProfile = transaction.objectStore(STORE_META).get('personalProfile');
      const currentRatings = transaction.objectStore(STORE_META).get('exerciseRatings');
      const currentMeasures = transaction.objectStore(STORE_MEASURES).getAll();
      const currentExercises = transaction.objectStore(STORE_EXERCISES).getAll();
      let loaded = 0;
      const commit = () => {
        if (++loaded !== 7) return;
        try {
          if (existing.result.some(session => !session.finishedAt && !session.deletedAt)) {
            throw new Error('Termina la sesion de entrenamiento antes de importar un respaldo.');
          }
          if (expectedRoutines && JSON.stringify(library.result) !== JSON.stringify(expectedRoutines)) {
            throw new Error('La biblioteca cambió mientras revisabas el respaldo. Vuelve a importarlo para revisar los cambios.');
          }
          if (expectedState && (JSON.stringify(existing.result) !== JSON.stringify(expectedState.sessions) ||
              JSON.stringify(currentMeasures.result) !== JSON.stringify(expectedState.measures) ||
              JSON.stringify(currentExercises.result) !== JSON.stringify(expectedState.exercises) ||
              JSON.stringify(currentPreferences.result?.value) !== JSON.stringify(expectedState.preferences) ||
              JSON.stringify(currentProfile.result?.value) !== JSON.stringify(expectedState.personalProfile) ||
              JSON.stringify(currentRatings.result?.value) !== JSON.stringify(expectedState.exerciseRatings))) {
            throw new Error('Los datos locales cambiaron mientras revisabas el respaldo. Vuelve a importarlo; no se sobrescribió nada.');
          }
          const candidates = backupActiveRoutines(library.result, routines);
          if (candidates.length > 1 && !activeRoutineId) {
            throw new Error('El respaldo dejaría varias rutinas activas. Elige cuál conservar activa antes de importar.');
          }
          if (activeRoutineId && !candidates.some(record => record.id === activeRoutineId)) {
            throw new Error('La rutina elegida ya no es una opción válida. Vuelve a revisar el respaldo.');
          }
          const routineChanges = new Map(routines.map(record => [record.id, record]));
          if (activeRoutineId) {
            for (const candidate of candidates) routineChanges.set(candidate.id, { ...candidate, active: candidate.id === activeRoutineId });
          }
          if (personalProfile !== undefined) {
            const active = backupActiveRoutines(library.result, [...routineChanges.values()]);
            if (active.length === 1) {
              const target = active[0];
              routineChanges.set(target.id, { ...target, profile: { ...target.profile, ...validatePersonalProfile(personalProfile) } });
            }
          }
          const updatedAt = Date.now();
          for (const [store, records] of [[STORE_SESSIONS, sessions], [STORE_MEASURES, measures], [STORE_ROUTINES, [...routineChanges.values()]], [STORE_EXERCISES, exercises]]) {
            for (const record of records) transaction.objectStore(store).put({ ...record, updatedAt });
          }
          if (preferences !== undefined) {
            transaction.objectStore(STORE_META).put({ key: 'trainingPreferences',
              value: trainingPreferences({ ...currentPreferences.result?.value, ...preferences }) });
          }
          if (personalProfile !== undefined) transaction.objectStore(STORE_META).put({ key: 'personalProfile', value: validatePersonalProfile(personalProfile) });
          if (exerciseRatings !== undefined) transaction.objectStore(STORE_META).put({ key: 'exerciseRatings',
            value: validateExerciseRatings({ ...currentRatings.result?.value, ...exerciseRatings }) });
        } catch (error) {
          failure = error;
          transaction.abort();
        }
      };
      existing.onsuccess = library.onsuccess = currentPreferences.onsuccess = currentProfile.onsuccess = currentRatings.onsuccess = currentMeasures.onsuccess = currentExercises.onsuccess = commit;
    });
  },

  autoFinishSession: async (id, now = Date.now()) => {
    const connection = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = connection.transaction(STORE_SESSIONS, 'readwrite');
      const store = transaction.objectStore(STORE_SESSIONS);
      let result, failure;
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(failure || transaction.error || new Error('No se pudo cerrar la sesion.'));
      transaction.onerror = () => { failure ||= transaction.error; };
      const request = store.get(id);
      request.onsuccess = () => {
        try {
          const current = request.result;
          const closed = autoFinishSession(current, now);
          result = closed ? stamp(closed) : current;
          if (closed) store.put(result);
        } catch (error) { failure = error; transaction.abort(); }
      };
    });
  },
  putSession: async (session, expectedUpdatedAt = session.updatedAt) => {
    const connection = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = connection.transaction(STORE_SESSIONS, 'readwrite');
      const store = transaction.objectStore(STORE_SESSIONS);
      let failure, result;
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(failure || transaction.error || new Error('No se pudo guardar el entrenamiento.'));
      transaction.onerror = () => { failure ||= transaction.error; };
      const request = store.get(session.id);
      request.onsuccess = () => {
        try {
          const current = request.result;
          if (current?.deletedAt || current?.finishedAt) {
            const error = new Error('Este entrenamiento ya termino o se elimino en otra ventana. Revisa el historial antes de editar.');
            error.name = 'SessionConflictError';
            throw error;
          }
          if (current?.updatedAt !== expectedUpdatedAt) {
            const error = new Error('Este entrenamiento cambio en otra ventana. Tus cambios siguen en pantalla; revisa la version guardada antes de continuar.');
            error.name = 'SessionConflictError';
            throw error;
          }
          result = stamp(session);
          result.updatedAt = Math.max(result.updatedAt, Number.isFinite(current?.updatedAt) ? current.updatedAt + 1 : 0);
          store.put(result);
        } catch (error) { failure = error; transaction.abort(); }
      };
    });
  },
  putSessionRaw: (s) => tx(STORE_SESSIONS, 'readwrite', st => st.put(s)),
  getSession: (id) => tx(STORE_SESSIONS, 'readonly', st => st.get(id)),
  deleteSession: (id, expected) => expected && expected.id === id
    ? db.updateSession(expected, current => ({ ...current, deletedAt: Date.now() }))
    : softDelete(STORE_SESSIONS, id),
  allSessions: () => tx(STORE_SESSIONS, 'readonly', st => st.getAll()),
  clearSessions: () => softDeleteAll(STORE_SESSIONS),

  putMeasure: (m) => tx(STORE_MEASURES, 'readwrite', st => st.put(stamp(m))),
  putMeasureRaw: (m) => tx(STORE_MEASURES, 'readwrite', st => st.put(m)),
  deleteMeasure: (id) => softDelete(STORE_MEASURES, id),
  allMeasures: () => tx(STORE_MEASURES, 'readonly', st => st.getAll()),
  clearMeasures: () => softDeleteAll(STORE_MEASURES),

  putRoutine: (r) => tx(STORE_ROUTINES, 'readwrite', st => st.put(stamp(r))),
  putRoutineRaw: (r) => tx(STORE_ROUTINES, 'readwrite', st => st.put(r)),
  deleteRoutine: (id) => tx(STORE_ROUTINES, 'readwrite', st => st.delete(id)),
  allRoutines: () => tx(STORE_ROUTINES, 'readonly', st => st.getAll()),

  putExercise: (exercise) => tx(STORE_EXERCISES, 'readwrite', st => st.put(stamp(exercise))),
  putExerciseRaw: (exercise) => tx(STORE_EXERCISES, 'readwrite', st => st.put(exercise)),
  getExercise: (id) => tx(STORE_EXERCISES, 'readonly', st => st.get(id)),
  deleteExercise: (id) => softDelete(STORE_EXERCISES, id),
  allExercises: () => tx(STORE_EXERCISES, 'readonly', st => st.getAll()),

  getMeta: (key) => tx(STORE_META, 'readonly', st => st.get(key)).then(r => r?.value),
  setMeta: (key, value) => tx(STORE_META, 'readwrite', st => st.put({ key, value }))
};

/** Pide a iOS/Safari que marque el almacenamiento como persistente (no evictable). */
export async function requestPersistence() {
  if (!navigator.storage?.persist) return { supported: false, persisted: false };
  const already = await navigator.storage.persisted?.();
  if (already) return { supported: true, persisted: true };
  const persisted = await navigator.storage.persist();
  return { supported: true, persisted };
}

export async function storageEstimate() {
  if (!navigator.storage?.estimate) return null;
  return navigator.storage.estimate();
}
