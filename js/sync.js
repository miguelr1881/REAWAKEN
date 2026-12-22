/**
 * Sincronización con Supabase vía REST (sin SDK, para no cargar dependencias
 * en una app que tiene que funcionar sin señal en el gym).
 *
 * Estrategia offline-first: IndexedDB manda. Al sincronizar se bajan todas las
 * filas remotas, se fusionan con las locales quedándose con el `updatedAt` más
 * reciente, y se suben las locales que van adelante. El volumen es de unas
 * cuantas decenas de filas, así que una pasada completa es más simple y segura
 * que llevar una cola de cambios.
 */

import { db } from './db.js';
import { normalizeProfile, validatePersonalProfile } from './profile.js';
import { validateTrainingPreferences } from './training-preferences.js';
import { repertoireLists } from './routine-generator.js';
import { validateExerciseRatings } from './exercise-ratings.js';
import { prepareBackup } from './backup.js';

const state = {
  url: null,
  anonKey: null,
  session: null   // { access_token, refresh_token, expires_at, user }
};

const listeners = new Set();
let pendingSync = null;
let lastError = null;
const SYNC_OWNER_META = 'syncDataOwner';
const DEFAULT_URL = 'https://izneyvdlthcwalpdzton.supabase.co';
const DEFAULT_KEY = 'sb_publishable_1kIJr5cGohmdnLc07l-8FQ_POa32MXh';
export const onSyncChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = () => listeners.forEach(fn => fn(status()));

export function status() {
  return {
    configured: Boolean(state.url && state.anonKey),
    defaultProject: state.url === DEFAULT_URL && state.anonKey === DEFAULT_KEY,
    signedIn: Boolean(state.session?.access_token),
    email: state.session?.user?.email || null,
    online: navigator.onLine,
    syncing: Boolean(pendingSync),
    error: lastError
  };
}

export async function loadConfig() {
  const cfg = await db.getMeta('supabase');
  const custom = Boolean(cfg?.url && cfg?.anonKey);
  state.url = custom ? cfg.url.replace(/\/+$/, '') : DEFAULT_URL;
  state.anonKey = custom ? cfg.anonKey : DEFAULT_KEY;
  state.session = (await db.getMeta('supabaseSession')) || null;
  emit();
  return status();
}

export async function saveConfig(url, anonKey) {
  const raw = String(url || '').trim().replace(/\s+/g, '');
  if (!raw) throw new Error('Falta la URL del proyecto');

  // Se acepta la URL tal cual la muestra el dashboard, con o sin https, con o
  // sin "/rest/v1/". Solo interesa el dominio.
  let host;
  try {
    host = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).host;
  } catch {
    throw new Error(`No pude leer esa URL: "${raw.slice(0, 40)}"`);
  }
  if (!/\.supabase\.(co|in)$/i.test(host)) {
    throw new Error(`El dominio debe terminar en .supabase.co · recibí "${host}"`);
  }

  const key = String(anonKey || '').trim();
  if (!key) throw new Error('Falta la clave publishable');

  state.url = `https://${host.toLowerCase()}`;
  state.anonKey = key;
  await db.setMeta('supabase', { url: state.url, anonKey: state.anonKey });
  emit();
}

export async function forgetConfig() {
  state.url = DEFAULT_URL;
  state.anonKey = DEFAULT_KEY;
  state.session = null;
  await db.setMeta('supabase', null);
  await db.setMeta('supabaseSession', null);
  emit();
}

/* ============================== Auth ============================== */

async function authFetch(path, body) {
  const res = await fetch(`${state.url}/auth/v1/${path}`, {
    method: 'POST',
    headers: { apikey: state.anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error_description || data.msg || data.message || 'Error de autenticación');
  return data;
}

async function storeSession(data) {
  state.session = {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: Date.now() + (data.expires_in ?? 3600) * 1000,
    user: data.user
  };
  await db.setMeta('supabaseSession', state.session);
  emit();
}

export async function signUp(email, password) {
  const data = await authFetch('signup', { email, password });
  if (data.access_token) await storeSession(data);
  return data;
}

export async function signIn(email, password) {
  await storeSession(await authFetch('token?grant_type=password', { email, password }));
}

export async function signOut() {
  state.session = null;
  await db.setMeta('supabaseSession', null);
  emit();
}

async function accessToken() {
  if (!state.session) throw new Error('Inicia sesión primero');
  if (Date.now() < state.session.expires_at - 60000) return state.session.access_token;
  await storeSession(await authFetch('token?grant_type=refresh_token', { refresh_token: state.session.refresh_token }));
  return state.session.access_token;
}

/* ============================== REST ============================== */

async function rest(table, { method = 'GET', query = '', body, prefer } = {}) {
  const token = await accessToken();
  const headers = {
    apikey: state.anonKey,
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json'
  };
  if (prefer) headers.Prefer = prefer;

  const res = await fetch(`${state.url}/rest/v1/${table}${query}`, {
    method, headers, body: body ? JSON.stringify(body) : undefined
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    if (table === 'account_data' && ['PGRST205', '42P01'].includes(err.code)) {
      throw new Error('Respaldo incompleto: falta activar las fichas y los ajustes en Supabase');
    }
    if (table === 'routines' && /profile/i.test(err.message || '') && ['PGRST204', '42703'].includes(err.code)) {
      throw new Error('Tu perfil está guardado en este dispositivo. Falta añadir routines.profile en Supabase para sincronizar. Consulta SUPABASE-PERFIL.md.');
    }
    throw new Error(err.message || `Supabase respondió ${res.status}`);
  }
  return res.status === 204 ? null : res.json().catch(() => null);
}

/* ============================== Mapeo ============================== */

function routineDetails(record) {
  const details = {};
  if (typeof record.archived === 'boolean') details.archived = record.archived;
  if (typeof record.source === 'string') details.source = record.source;
  if (record.generation && typeof record.generation === 'object' && !Array.isArray(record.generation)) details.generation = record.generation;
  for (const key of ['createdAt', 'lastUsedAt', 'userModifiedAt', 'deletedAt']) {
    if (Number.isSafeInteger(record[key])) details[key] = record[key];
  }
  return details;
}

const toRemote = {
  sessions: (s, uid) => ({
    id: s.id, user_id: uid, day_id: s.dayId,
    started_at: s.startedAt, finished_at: s.finishedAt ?? null,
    entries: { ...s.entries, ...(s.routineSnapshot ? { _routineSnapshot: s.routineSnapshot } : {}) }, notes: s.notes ?? null,
    deleted_at: s.deletedAt ?? null, updated_at: s.updatedAt || s.startedAt
  }),
  measures: (m, uid) => ({
    id: m.id, user_id: uid, at: m.at, values: m.values,
    deleted_at: m.deletedAt ?? null, updated_at: m.updatedAt || m.at
  }),
  routines: (r, uid) => ({
    id: r.id, user_id: uid, name: r.name, days: r.days,
    profile: { ...(r.profile ? normalizeProfile(r.profile) : {}), _routine: routineDetails(r) },
    active: Boolean(r.active), updated_at: r.updatedAt || Date.now()
  })
};

const toLocal = {
  sessions: (r) => ({
    id: r.id, dayId: r.day_id, startedAt: Number(r.started_at),
    finishedAt: r.finished_at === null ? null : Number(r.finished_at),
    entries: Object.fromEntries(Object.entries(r.entries || {}).filter(([key]) => key !== '_routineSnapshot')),
    routineSnapshot: r.entries?._routineSnapshot || undefined, notes: r.notes || '',
    deletedAt: r.deleted_at ? Number(r.deleted_at) : undefined,
    updatedAt: Number(r.updated_at)
  }),
  measures: (r) => ({
    id: r.id, at: Number(r.at), values: r.values || {},
    deletedAt: r.deleted_at ? Number(r.deleted_at) : undefined,
    updatedAt: Number(r.updated_at)
  }),
  routines: (r) => ({
    id: r.id, name: r.name, days: r.days || [], active: r.active,
    ...(r.profile && (!r.profile._routine || 'name' in r.profile) ? { profile: normalizeProfile(r.profile) } : {}),
    ...routineDetails(r.profile?._routine || {}), updatedAt: Number(r.updated_at)
  })
};

const readers = {
  sessions: () => db.allSessions(),
  measures: () => db.allMeasures(),
  routines: () => db.allRoutines()
};

const writers = {
  sessions: (r) => db.putSessionRaw(r),
  measures: (r) => db.putMeasureRaw(r),
  routines: (r) => db.putRoutineRaw(r)
};

/* ============================== Sincronización ============================== */

function routineContentKey(routine) {
  return accountKey({
    name: String(routine?.name || ''),
    days: Array.isArray(routine?.days) ? routine.days : []
  });
}

function localRoutineConflictId(local) {
  let id;
  do {
    id = `local-copy-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  } while (local.has(id));
  return id;
}

async function syncTable(table, uid) {
  const remoteRows = (await rest(table, { query: `?select=*&user_id=eq.${uid}` })) || [];
  const remote = new Map(remoteRows.map(r => [r.id, toLocal[table](r)]));
  const local = new Map((await readers[table]()).map(r => [r.id, r]));

  if (table === 'routines') {
    for (const row of remoteRows) {
      const mine = local.get(row.id);
      if (row.profile?._routine || !mine || mine.updatedAt !== Number(row.updated_at) ||
          routineContentKey(mine) !== routineContentKey(row)) continue;
      const details = routineDetails(mine);
      if (!Object.keys(details).length) continue;
      const result = await rest(table, { method: 'PATCH', prefer: 'return=representation',
        query: `?user_id=eq.${encodeURIComponent(uid)}&id=eq.${encodeURIComponent(row.id)}&updated_at=eq.${mine.updatedAt}&profile->_routine=is.null&select=id`,
        body: { profile: { ...row.profile, _routine: details } } });
      if (!result?.length) throw new Error('La rutina cambió en otro dispositivo. Vuelve a sincronizar.');
    }
  }

  let pulled = 0;
  for (const [id, rec] of remote) {
    const mine = local.get(id);
    const isLegacyRoutineSeed = table === 'routines' && mine?.id === 'active' && mine.source === 'legacy' && !mine.userModifiedAt;
    if (isLegacyRoutineSeed && routineContentKey(mine) !== routineContentKey(rec)) {
      const preserved = {
        ...mine,
        id: localRoutineConflictId(local),
        name: `${mine.name || 'Mi rutina'} · copia local`,
        active: false,
        archived: true
      };
      await writers.routines(preserved);
      local.set(preserved.id, preserved);
    }
    if (!mine || isLegacyRoutineSeed || (rec.updatedAt || 0) > (mine.updatedAt || 0)) {
      const merged = table === 'routines' && mine && !isLegacyRoutineSeed ? { ...mine, ...rec } : rec;
      await writers[table](merged);
      local.set(id, merged);
      pulled++;
    }
  }

  const toPush = [];
  for (const [id, rec] of local) {
    const theirs = remote.get(id);
    if (!theirs || (rec.updatedAt || 0) > (theirs.updatedAt || 0)) toPush.push(toRemote[table](rec, uid));
  }
  if (toPush.length) {
    await rest(table, { method: 'POST', body: toPush, prefer: 'resolution=merge-duplicates,return=minimal' });
  }

  return { pulled, pushed: toPush.length };
}

async function ensureSyncOwner(uid) {
  const owner = await db.getMeta(SYNC_OWNER_META);
  if (!owner) {
    await db.setMeta(SYNC_OWNER_META, uid);
    return;
  }
  if (owner !== uid) {
    throw new Error('Este dispositivo conserva datos locales de otra cuenta. Se detuvo la sincronización para no mezclarlos.');
  }
}

function accountKey(value) {
  return JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
}

function accountData(value) {
  if (value?.version !== 1 || !Array.isArray(value.exercises) ||
      Object.keys(value).some(key => !['version', 'exercises', 'trainingPreferences', 'personalProfile', 'theme', 'multimediaAudio'].includes(key)) ||
      (value.multimediaAudio !== undefined && typeof value.multimediaAudio !== 'boolean') ||
      (value.theme !== undefined && !['light', 'dark', 'auto'].includes(value.theme))) {
    throw new Error('Formato de respaldo de cuenta no compatible.');
  }
  const exercises = value.exercises.length ? prepareBackup({ app: 'gymtrack', sessions: [], exercises: value.exercises }).exercises : [];
  exercises.sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  return { version: 1, exercises, theme: value.theme, multimediaAudio: value.multimediaAudio,
    trainingPreferences: value.trainingPreferences === undefined ? undefined : validateTrainingPreferences(value.trainingPreferences),
    personalProfile: value.personalProfile === undefined ? undefined : validatePersonalProfile(value.personalProfile) };
}

async function syncAccountData(uid) {
  const [exercises, trainingPreferences, personalProfile, theme, multimediaAudio, previous] = await Promise.all([
    db.allExercises(), ...['trainingPreferences', 'personalProfile', 'theme', 'multimediaAudio', 'accountDataSync'].map(key => db.getMeta(key))
  ]);
  const checkOwner = async () => {
    if (state.session?.user?.id !== uid || await db.getMeta(SYNC_OWNER_META) !== uid || (previous && previous.owner !== uid)) {
      throw new Error('Verifica la cuenta antes de respaldar tus datos.');
    }
  };
  await checkOwner();
  const local = accountData({ version: 1, exercises, trainingPreferences, personalProfile, theme, multimediaAudio });
  const table = 'account_data';
  const query = `?user_id=eq.${encodeURIComponent(uid)}&select=revision,payload`;
  const rows = await rest(table, { query });
  if (!Array.isArray(rows) || rows.length > 1 || (rows.length && !rows[0]?.revision) || (!rows.length && previous)) {
    throw new Error('No se pudo verificar el respaldo de cuenta.');
  }
  const [remote] = rows;
  const cloud = remote ? accountData(remote.payload) : { version: 1, exercises: [] };
  const base = previous?.payload;
  const conflict = 'Hay cambios incompatibles en fichas o ajustes. No se sobrescribieron.';
  function choose(mine, theirs, old) {
    if (mine === undefined || accountKey(mine) === accountKey(old)) return theirs ?? mine;
    if (theirs === undefined || accountKey(theirs) === accountKey(old) || accountKey(theirs) === accountKey(mine)) return mine;
    throw new Error(conflict);
  }
  const index = records => new Map(records?.map(record => [record.id, record]));
  const merged = index(cloud.exercises), origin = index(base?.exercises);
  for (const record of local.exercises) merged.set(record.id, choose(record, merged.get(record.id), origin.get(record.id)));
  const payload = { version: 1, exercises: [...merged.keys()].sort().map(id => merged.get(id)),
    personalProfile: choose(local.personalProfile, cloud.personalProfile, base?.personalProfile),
    multimediaAudio: choose(multimediaAudio, cloud.multimediaAudio, base?.multimediaAudio),
    theme: choose(theme, cloud.theme, base?.theme) };
  if (local.trainingPreferences || cloud.trainingPreferences) {
    payload.trainingPreferences = { ...cloud.trainingPreferences };
    for (const [key, value] of Object.entries(local.trainingPreferences || {})) {
      payload.trainingPreferences[key] = choose(value, cloud.trainingPreferences?.[key], base?.trainingPreferences?.[key]);
    }
  }
  const pushed = accountKey(payload) !== accountKey(cloud);
  const pulled = accountKey(payload) !== accountKey(local);
  let revision = remote?.revision;
  if (pushed) {
    await checkOwner();
    revision = crypto.randomUUID();
    const result = await rest(table, { method: remote ? 'PATCH' : 'POST',
      query: remote ? `${query}&revision=eq.${encodeURIComponent(remote.revision)}` : '?select=revision',
      body: { user_id: uid, revision, payload }, prefer: 'return=representation' });
    if (result?.[0]?.revision !== revision) throw new Error(conflict);
  }
  if (revision && (revision !== previous?.revision || pulled)) {
    await checkOwner();
    await db.applyAccountData({ exercises, trainingPreferences, personalProfile, theme, multimediaAudio }, payload, uid, revision, previous?.revision);
  }
  return { pulled: Number(pulled), pushed: Number(pushed) };
}

let ratingQueue = Promise.resolve();

export function syncRatings() {
  const uid = state.session?.user?.id;
  const task = ratingQueue.then(async () => {
    if (!uid || uid !== state.session?.user?.id || !navigator.onLine) return null;
    const [owner, saved, previous] = await Promise.all([db.getMeta(SYNC_OWNER_META), db.getMeta('exerciseRatings'), db.getMeta('ratingsSync')]);
    if (owner !== uid || (previous && previous.owner !== uid)) throw new Error('Verifica la cuenta antes de sincronizar las valoraciones.');
    const local = validateExerciseRatings(saved);
    const base = validateExerciseRatings(previous?.ratings);
    const query = `?user_id=eq.${encodeURIComponent(uid)}&select=revision,payload`;
    const table = 'exercise_ratings';
    const rows = await rest(table, { query });
    if (!Array.isArray(rows) || rows.length > 1 || (rows.length && (!rows[0]?.revision || !rows[0]?.payload)) || (!rows.length && previous)) {
      throw new Error('No se pudieron verificar las valoraciones de la nube.');
    }
    const remote = rows[0];
    const cloud = validateExerciseRatings(remote?.payload);
    const merged = { ...cloud };
    const conflict = 'Hay valoraciones distintas en otro dispositivo. No se sobrescribieron.';
    for (const key of new Set([...Object.keys(base), ...Object.keys(local)])) {
      if (local[key] === base[key]) continue;
      if (cloud[key] !== base[key] && cloud[key] !== local[key]) throw new Error(conflict);
      if (local[key] === undefined) delete merged[key];
      else merged[key] = local[key];
    }
    let revision = remote?.revision;
    if (JSON.stringify(merged) !== JSON.stringify(cloud)) {
      if (uid !== state.session?.user?.id || await db.getMeta(SYNC_OWNER_META) !== uid) throw new Error(conflict);
      revision = crypto.randomUUID();
      const result = await rest(table, { method: remote ? 'PATCH' : 'POST',
        query: remote ? `${query}&revision=eq.${encodeURIComponent(remote.revision)}` : '?select=revision',
        body: { user_id: uid, revision, payload: merged }, prefer: 'return=representation' });
      if (result?.[0]?.revision !== revision) throw new Error(conflict);
    }
    if (uid !== state.session?.user?.id) throw new Error(conflict);
    if (!revision || (previous?.revision === revision && JSON.stringify(local) === JSON.stringify(merged))) return local;
    return db.replaceRatings(local, merged, { owner: uid, revision, previous: previous?.revision });
  });
  ratingQueue = task.catch(() => null);
  return task;
}

export async function syncRepertoire({ automatic = false } = {}) {
  const uid = state.session?.user?.id;
  if (!uid) throw new Error('Conecta tu cuenta de Supabase en Ajustes.');
  if (!navigator.onLine) throw new Error('Sin conexión. Las listas siguen en este dispositivo.');
  const owner = await db.getMeta(SYNC_OWNER_META);
  const local = await db.getMeta('repertoireLists');
  if ((owner && owner !== uid) || (local?.owner && local.owner !== uid)) throw new Error('Estas listas pertenecen a otra cuenta.');
  if (automatic && local && owner !== uid && local.owner !== uid) return null;
  const table = 'exercise_repertoires';
  const query = `?user_id=eq.${encodeURIComponent(uid)}&select=revision,payload`;
  const rows = await rest(table, { query });
  if (!Array.isArray(rows)) throw new Error('No se pudo consultar el repertorio.');
  let [remote] = rows;
  if (!remote && !local) return [];
  if (remote) repertoireLists(remote.payload);
  if (remote && !local?.dirty && local?.revision === remote.revision) return repertoireLists(local);
  const conflict = 'Las listas cambiaron en otro dispositivo. Se conservaron ambas versiones sin sobrescribirlas.';
  if (local && (local.dirty || !local.revision)) {
    const payload = { version: 1, lists: local.lists.map(({ id, name, items }) => ({ id, name, items })) };
    repertoireLists(payload);
    const remoteLists = remote?.payload.lists.map(({ id, name, items }) => ({ id, name, items }));
    if (JSON.stringify(remoteLists) !== JSON.stringify(payload.lists)) {
      if ((remote?.revision || null) !== (local.revision || null)) throw new Error(conflict);
      const revision = crypto.randomUUID();
      const result = await rest(table, { method: remote ? 'PATCH' : 'POST',
        query: remote ? `${query}&revision=eq.${encodeURIComponent(remote.revision)}` : '?select=revision,payload',
        body: { user_id: uid, payload, revision }, prefer: 'return=representation' });
      if (result?.[0]?.revision !== revision) throw new Error(conflict);
      remote = result[0];
    }
  }
  if (!remote) throw new Error(conflict);
  const lists = repertoireLists(remote.payload);
  if (state.session?.user?.id !== uid || JSON.stringify(await db.getMeta('repertoireLists')) !== JSON.stringify(local)) throw new Error(conflict);
  await db.setMeta('repertoireLists', { version: 1, lists: remote.payload.lists, owner: uid, revision: remote.revision });
  return lists;
}

async function performSync() {
  if (!status().configured) throw new Error('Configura Supabase primero');
  if (!status().signedIn) throw new Error('Inicia sesión primero');
  if (!navigator.onLine) throw new Error('Sin conexión');
  const sessions = await db.allSessions();
  if (sessions.some(session => !session.finishedAt && !session.deletedAt)) {
    throw new Error('Termina la sesión de entrenamiento antes de sincronizar. Tus datos siguen guardados aquí.');
  }

  const uid = state.session.user.id;
  await ensureSyncOwner(uid);
  const result = { pulled: 0, pushed: 0 };
  for (const table of ['routines', 'sessions', 'measures']) {
    const r = await syncTable(table, uid);
    result.pulled += r.pulled;
    result.pushed += r.pushed;
  }
  const ratings = await syncRatings();
  const lists = await syncRepertoire({ automatic: true });
  const account = await syncAccountData(uid);
  result.pulled += account.pulled;
  result.pushed += account.pushed;
  if (!ratings || !lists || state.session?.user?.id !== uid) {
    throw new Error('Respaldo pendiente. Revisa las valoraciones y las listas privadas.');
  }
  const completed = Date.now();
  await db.setMeta('lastSync', completed);
  await db.setMeta('lastAccountBackup', completed);
  emit();
  return result;
}

let repeatSync = false;
export function syncAll() {
  if (pendingSync) {
    repeatSync = true;
    return pendingSync;
  }
  lastError = null;
  const owner = state.session?.user?.id;
  pendingSync = (async () => {
    const total = { pulled: 0, pushed: 0 };
    do {
      repeatSync = false;
      const result = await performSync();
      total.pulled += result.pulled;
      total.pushed += result.pushed;
    } while (repeatSync && owner === state.session?.user?.id);
    return total;
  })().catch(error => {
    lastError = error.message;
    throw error;
  }).finally(() => {
    pendingSync = null;
    emit();
  });
  emit();
  return pendingSync;
}

/** Sincroniza sin ruido: los errores no deben interrumpir un entrenamiento. */
export async function syncQuietly() {
  try {
    if (status().configured && status().signedIn && navigator.onLine) {
      if (await db.getMeta(SYNC_OWNER_META) !== state.session.user.id) return null;
      return await syncAll();
    }
  } catch {
    // Se reintenta en la siguiente apertura.
  }
  return null;
}
