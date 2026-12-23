import { DEFAULT_ROUTINE, PROFILE, totalSets } from './routine.js';
import { db, requestPersistence, storageEstimate } from './db.js';
import { prepareBackup, backupActiveRoutines } from './backup.js';
import { INBODY_FIELDS, parseInBody, formatValue, consistency, fieldMeta } from './inbody.js';
import { parseRoutineText, sanitizeRoutine, DAY_ACCENTS } from './routine-parser.js';
import { extractRoutinePdf } from './routine-pdf.js';
import { EXERCISE_CATALOG, PLYOMETRICS } from './exercise-catalog.js';
import { homeModes, homePlan } from './home-workout.js';
import * as sync from './sync.js?v=2.9.46';
import { MUSCLE_GROUPS, exerciseFocus, exerciseGroups, imageSearchUrl, muscleAtlas, dayFocus } from './exercise-info.js';
import { EMPTY_PROFILE, normalizeProfile, validProfileDate, monthlyInBody, validatePersonalProfile } from './profile.js';
import { isSoloCardio, sessionDuration, trainingAchievements } from './progress.js';
import { enterView, resizeContent, disclose, bindDisclosures, bindAdaptiveTabbar } from './motion.js';
import { createTrainingUI } from './training-ui.js';
import { equipmentChoice, equipmentAliases, setRecord, comparisonKey, personalBestForSet, normalizeExercise, canonicalExerciseName, exerciseNameKey as movementNameKey, matchesExerciseName, trainingCoverage, repPrescription } from './intelligence.js';
import { autoFinishSession, correctSessionDetails, correctSessionWeight, movementLoadHistory, movementHistoryRows } from './session-history.js';
import { trainingPreferences, createScreenWakeLock, validAutoFinishMinutes } from './training-preferences.js';
import { sessionPersonalRecords } from './personal-records.js';
import { generateRoutine, conditioningChoices, repertoireLists, routineBalance } from './routine-generator.js?v=2.9.33';
import { exerciseRatingKey, exerciseRating, ratingEntries, pendingRatings, resetSourceRatings, validateExerciseRatings } from './exercise-ratings.js?v=2.9.33';

const APP_VERSION = '2.9.53';
const jumpsByName = new Map(PLYOMETRICS.map(item => [movementNameKey(item.name), item]));

/* ============================== Estado ============================== */

const state = {
  view: 'home',
  routine: DEFAULT_ROUTINE,   // rutina activa
  routineId: null,
  routines: [],               // catálogo local de rutinas guardadas
  routineRevisions: new Map(),
  routineConflict: false,
  activeRoutineId: null,
  exercises: [],
  exerciseRatings: {},
  repertoires: [],
  profile: normalizeProfile(),
  personalProfile: undefined,
  session: null,              // sesión activa (finishedAt === null)
  sessions: [],               // historial completo
  measures: [],               // mediciones InBody
  draft: null,                // rutina en edición
  edDay: 0,                   // día visible en el editor
  edDirty: false,             // el borrador tiene cambios sin guardar
  draftRoutineId: null,
  draftBaseline: null,
  draftGeneration: null,
  draftRoutineName: '',
  draftActivate: true,
  draftSource: 'manual',
  theme: 'auto',
  statsTab: 'strength',
  strengthQuery: '',
  chartMetric: 'pbf',
  viewScroll: {},
  restSeconds: 45,
  keepScreenAwake: false,
  muscleSuggestions: false,
  autoFinishMinutes: 120,
  wakeLockStatus: 'inactive',
  sessionSaveStatus: 'saved',
  multimediaAudio: false,
  rest: { id: null, left: 0, total: 45 }
};

const dayById = (id) => state.routine.find(d => d.id === id);
const sessionDay = session => session?.routineSnapshot || dayById(session?.dayId);
const recordedSet = value => value === true || (typeof value === 'string' && /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()) && Number.isFinite(Number(value)));

function findMovement(movementId) {
  for (const day of state.routine) {
    for (const block of day.blocks) {
      const m = block.movements.find(x => x.id === movementId);
      if (m) return { day, block, movement: m };
    }
  }
  return null;
}

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));
const resetTabbar = bindAdaptiveTabbar($('#tabbar'), () => document.body.classList.contains('in-workout') || document.body.classList.contains('sheet-open'));

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now() + '-' + Math.random().toString(36).slice(2));

const screenWakeLock = createScreenWakeLock(
  () => state.keepScreenAwake && state.view === 'workout' && Boolean(state.session),
  status => {
    state.wakeLockStatus = status;
    if ($('#wake-support')) $('#wake-support').textContent = wakeLockDescription();
  }
);

const trainingUI = createTrainingUI({
  state, dayFor: sessionDay, esc, openSheet, closeSheet, saveSession, startRest,
  onSaveError: warnSessionSave,
  onRecordChange: movementId => updatePersonalRecords(movementId),
  redraw: () => { const scroll = window.scrollY; renderBlocks(sessionDay(state.session)); updateWorkoutHeader(); window.scrollTo(0, scroll); },
  showSession: showSessionDetail
});

/* ============================== Utilidades ============================== */

function fmtDate(ts, opts = { weekday: 'long', day: 'numeric', month: 'long' }) {
  return new Date(ts).toLocaleDateString('es-MX', opts);
}

function fmtDuration(ms) {
  const min = Math.round(ms / 60000);
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${min % 60} min`;
}

function toastCopy(msg) {
  const copy = document.createElement('span');
  copy.className = 'toast-copy';
  const parts = String(msg).split(/\s+·\s+/);
  if (parts.length > 1) {
    const title = document.createElement('strong');
    title.textContent = parts.shift();
    const detail = document.createElement('span');
    detail.className = 'toast-text';
    detail.textContent = parts.join(' · ');
    copy.append(title, detail);
  } else {
    const text = document.createElement('span');
    text.className = 'toast-text';
    text.textContent = msg;
    copy.append(text);
  }
  return copy;
}

/** `action` opcional: `{ label, fn }` pinta un botón dentro del toast (deshacer). */
function toast(msg, action = null, duration = action ? 10000 : 6500, dismissible = true) {
  const el = $('#toast');
  const dismiss = () => {
    clearTimeout(el._t);
    el.inert = true;
    el.classList.remove('show', 'has-action', 'dismissible');
    el.replaceChildren();
  };
  el.inert = false;
  el.replaceChildren(toastCopy(msg));
  el.classList.toggle('has-action', !!action);
  el.classList.toggle('dismissible', dismissible);
  if (action) {
    const btn = document.createElement('button');
    btn.className = 'toast-action';
    btn.textContent = action.label;
    btn.onclick = () => { dismiss(); action.fn(); };
    el.append(btn);
  }
  if (dismissible) {
    const close = document.createElement('button');
    close.className = 'toast-close';
    close.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    close.setAttribute('aria-label', 'Cerrar aviso');
    close.title = 'Cerrar aviso';
    close.onclick = dismiss;
    el.append(close);
  }
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(dismiss, duration);
}

function haptic() {
  // iOS ignora vibrate; el feedback visual va por CSS. Se mantiene por compatibilidad Android.
  navigator.vibrate?.(8);
}

function freezeControls(controls) {
  const previous = controls.map(control => control.disabled);
  controls.forEach(control => { control.disabled = true; });
  return () => controls.forEach((control, index) => { control.disabled = previous[index]; });
}

function isStandalone() {
  return window.navigator.standalone === true ||
    window.matchMedia('(display-mode: standalone)').matches;
}

/* ---------- Tema ---------- */

const prefersLight = window.matchMedia('(prefers-color-scheme: light)');

function applyTheme(pref) {
  state.theme = pref;
  const light = pref === 'light' || (pref === 'auto' && prefersLight.matches);
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  $('#meta-theme-color').setAttribute('content', getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
  $('#meta-status-bar').setAttribute('content', light ? 'default' : 'black-translucent');
  // Espejo en localStorage para poder aplicar el tema antes de pintar en el siguiente arranque.
  try { localStorage.setItem('theme', pref); } catch { /* modo privado */ }
  $$('#theme-seg button').forEach(button => {
    const selected = button.dataset.themeOpt === pref;
    button.classList.toggle('on', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
}

let confirmedTheme = 'auto', themeRevision = 0, themeQueue = Promise.resolve();

async function setTheme(pref) {
  if (!['auto', 'dark', 'light'].includes(pref)) {
    console.error('Preferencia de tema no válida.');
    toast('No se pudo aplicar ese tema.');
    return false;
  }
  const revision = ++themeRevision;
  applyTheme(pref);
  const writing = themeQueue.then(() => db.setMeta('theme', pref));
  themeQueue = writing.then(() => undefined, () => undefined);
  try {
    await writing;
    confirmedTheme = pref;
    scheduleAccountBackup();
    return true;
  } catch (error) {
    console.error('No se pudo guardar el tema.', error);
    if (revision === themeRevision) {
      applyTheme(confirmedTheme);
      toast('No se pudo guardar el tema. Se conservó el anterior; vuelve a intentarlo.');
    }
    return false;
  }
}

prefersLight.addEventListener('change', () => { if (state.theme === 'auto') applyTheme('auto'); });

/* ============================== Sesiones ============================== */

function newSession(dayId, day = dayById(dayId)) {
  state.workoutScroll = 0;
  const entries = {};
  entries._cycle = { id: day.cycleId || 'legacy', name: day.cycleName || 'Historial sin ciclo' };
  if (state.autoFinishMinutes > 0) entries._autoFinish = { version: 1, limitMinutes: state.autoFinishMinutes };
  for (const block of day.blocks) {
    for (const mv of block.movements) {
      entries[mv.id] = Array.from({ length: block.sets }, () => (mv.kind === 'weight' ? '' : false));
    }
  }
  return { id: uid(), dayId, routineSnapshot: JSON.parse(JSON.stringify(day)), startedAt: Date.now(), finishedAt: null, notes: '', entries };
}

function updatePersonalRecords(movementId, celebrate = false) {
  const movement = sessionDay(state.session)?.blocks.flatMap(block => block.movements).find(item => item.id === movementId);
  if (!movement) return;
  for (const cell of $$('#blocks .set[data-mid]').filter(item => item.dataset.mid === movementId)) {
    const index = Number(cell.dataset.idx);
    const best = personalBestForSet(state.session, movement, index, state.sessions, sessionDay);
    const value = state.session.entries[movementId]?.[index];
    const isPr = best !== null && recordedSet(value) && Number(value) > best;
    if (celebrate && isPr && !cell.classList.contains('pr')) toast(`¡Récord! Tu mejor con estas reps era ${best}`);
    cell.dataset.best = best ?? '';
    cell.classList.toggle('pr', isPr);
  }
}

function sessionProgress(session) {
  const day = sessionDay(session);
  if (!day) return { done: 0, total: 0, pct: 0 };
  let done = 0;
  const total = totalSets(day);
  // Se cuenta contra la rutina actual: una sesión vieja puede traer ejercicios que ya no existen.
  for (const block of day.blocks) {
    for (const mv of block.movements) {
      const arr = session.entries[mv.id] || [];
      for (let i = 0; i < block.sets; i++) {
        const v = arr[i];
        if (recordedSet(v)) done++;
      }
    }
  }
  return { done, total, pct: total ? Math.round((done / total) * 100) : 0 };
}

/** Rellena las series que falten: la rutina pudo cambiar con la sesión ya abierta. */
function ensureEntries(session, day) {
  let changed = false;
  for (const block of day.blocks) {
    for (const mv of block.movements) {
      const blank = mv.kind === 'weight' ? '' : false;
      const arr = session.entries[mv.id];
      if (!Array.isArray(arr)) {
        session.entries[mv.id] = Array.from({ length: block.sets }, () => blank);
        changed = true;
      } else if (arr.length < block.sets) {
        while (arr.length < block.sets) arr.push(blank);
        changed = true;
      }
    }
  }
  return changed;
}

let saveTimer = null;
function warnSessionSave(error) {
  console.error('No se pudo guardar el entrenamiento.', error);
  toast(error.name === 'SessionConflictError' ? error.message : 'No se pudo guardar. Tus cambios siguen en pantalla; vuelve a intentarlo antes de cerrar la app.');
}

let saveQueue = Promise.resolve(), saveRevision = 0, discardingSessionId = null;
function updateSaveStatus() {
  const label = $('#session-save-status');
  if (!label) return;
  const cloud = sync.status();
  const text = state.sessionSaveStatus === 'saving' ? 'Guardando…' : state.sessionSaveStatus === 'error' ? 'Sin guardar' :
    !navigator.onLine ? 'Guardado aquí · sin conexión' :
    cloud.configured && cloud.signedIn ? 'Guardado aquí · nube pendiente' : 'Guardado en este dispositivo';
  if (label.textContent !== text) label.textContent = text;
  $('#workout-save').dataset.state = state.sessionSaveStatus;
  $('#retry-session-save').hidden = state.sessionSaveStatus !== 'error';
  const summary = $('#summary-save-status');
  if (summary) summary.textContent = cloud.syncing ? 'Guardado aquí · sincronizando registros…' :
    cloud.error ? 'Guardado aquí · revisa la sincronización en Ajustes.' : 'Guardado en este dispositivo.';
}

let autoFinishTimer = null, autoFinishBusy = false;
const seenAutoFinishReviews = new Set();

function pendingAutoFinishReviews() {
  return state.sessions.filter(session => !session.deletedAt && session.finishedAt && session.entries?._autoFinish?.closedAt && !session.entries._autoFinish.reviewedAt)
    .sort((first, second) => first.finishedAt - second.finishedAt);
}

function scheduleAutoFinish() {
  clearTimeout(autoFinishTimer);
  const minutes = state.session?.entries?._autoFinish?.limitMinutes;
  if (!state.session || state.session.finishedAt || !validAutoFinishMinutes(minutes) || minutes === 0) return;
  const remaining = state.session.startedAt + minutes * 60000 - Date.now();
  autoFinishTimer = setTimeout(() => processAutoFinish(), remaining > 0 ? remaining : 30000);
}

function noteLastSet(element, recorded) {
  const automatic = state.session.entries._autoFinish;
  if (!automatic) return;
  const key = `${element.dataset.mid}:${element.dataset.idx}`;
  if (recorded) {
    automatic.lastSetKey = key;
    automatic.lastSetMinutes = Math.round((Date.now() - state.session.startedAt) / 60000);
    delete automatic.lastInteractionMinutes;
  } else if (automatic.lastSetKey === key) {
    delete automatic.lastSetKey;
    delete automatic.lastSetMinutes;
    delete automatic.lastInteractionMinutes;
  }
}

function noteWorkoutInteraction(event) {
  const session = state.session;
  const automatic = session?.entries._autoFinish;
  if (!event.isTrusted || document.hidden || !automatic || session.finishedAt || autoFinishBusy || !Number.isInteger(automatic.lastSetMinutes)) return;
  const minutes = Math.round((Date.now() - session.startedAt) / 60000);
  if (minutes <= (automatic.lastInteractionMinutes ?? automatic.lastSetMinutes) || minutes > automatic.lastSetMinutes + 10 || minutes >= automatic.limitMinutes) return;
  automatic.lastInteractionMinutes = minutes;
  saveSession();
}

function suggestedDuration(session) {
  const { lastSetMinutes, lastInteractionMinutes, limitMinutes } = session.entries._autoFinish;
  if (session.entries._durationMinutes != null || !Number.isInteger(lastSetMinutes) || lastSetMinutes < 5) return null;
  const recent = Number.isInteger(lastInteractionMinutes) && lastInteractionMinutes > lastSetMinutes && lastInteractionMinutes <= lastSetMinutes + 10;
  const minutes = recent ? lastInteractionMinutes : lastSetMinutes;
  return minutes <= limitMinutes - 10 ? minutes : null;
}

async function acceptAutoFinish(id, minutes = null) {
  const restoreControls = freezeControls($$('#sheet button, #sheet input, #sheet textarea'));
  sheetBusy = true;
  try {
    const current = await db.getSession(id);
    if (!current?.entries?._autoFinish?.closedAt || current.deletedAt) throw new Error('El registro ya no está disponible.');
    if (minutes !== null && (current.entries._autoFinish.reviewedAt || suggestedDuration(current) !== minutes)) throw new Error('La sesión cambió. Revisa la duración en Historial.');
    const saved = await db.updateSession(current, record => ({ ...record, entries: { ...record.entries,
      ...(minutes !== null ? { _durationMinutes: minutes } : {}),
      _autoFinish: { ...record.entries._autoFinish, reviewedAt: Date.now() } } }));
    state.sessions = state.sessions.map(session => session.id === id ? saved : session);
    sheetBusy = false;
    closeSheet(); renderHome(); renderHistory();
    sync.syncQuietly();
  } catch (error) {
    toast(error.message || 'No se pudo confirmar. La revisión sigue pendiente.');
  } finally { sheetBusy = false; restoreControls(); }
}

function showAutoFinishReview(session) {
  if (!session) return;
  seenAutoFinishReviews.add(session.id);
  const progress = sessionProgress(session);
  const minutes = progress.done ? suggestedDuration(session) : null;
  const estimate = minutes && fmtDuration(minutes * 60000);
  const source = minutes === session.entries._autoFinish.lastSetMinutes ? 'última serie registrada' : 'última interacción con el entrenamiento';
  openSheet(`<span class="eyebrow">Cierre automático</span><h2>${estimate ? `¿Entrenaste ${estimate}?` : 'Sesión cerrada automáticamente'}</h2><p>${esc(sessionDay(session)?.title || 'Tu entrenamiento')} · ${fmtDate(session.startedAt)}</p>
    <p id="auto-finish-status" data-limit-minutes="${session.entries._autoFinish.limitMinutes}">${estimate ? `Según tu ${source}. ` : ''}Cierre: ${fmtDuration(session.entries._autoFinish.limitMinutes * 60000)}.</p>
    <p>Guardamos ${progress.done} de ${progress.total} series. Las pendientes no se marcaron como hechas.</p>
    ${estimate ? `<button class="btn btn-primary" id="auto-finish-estimate">Guardar ${estimate}</button>` : ''}
    <button class="btn ${estimate ? 'btn-ghost' : 'btn-primary'}" id="auto-finish-edit">Editar duración</button>
    <div class="sheet-form-actions"><button class="btn btn-ghost" id="auto-finish-review">Revisar sesión</button><button class="btn btn-ghost" id="auto-finish-keep">Dejar así</button></div>`);
  $('#auto-finish-edit').onclick = () => openDurationEditor(session, () => {
    closeSheet(); renderHome(); renderHistory();
  }, true);
  if (estimate) $('#auto-finish-estimate').onclick = () => acceptAutoFinish(session.id, minutes);
  $('#auto-finish-review').onclick = () => showSessionDetail(session.id);
  $('#auto-finish-keep').onclick = () => acceptAutoFinish(session.id);
}

function maybeShowAutoFinishReview() {
  if (document.visibilityState !== 'visible' || state.session || state.draft || sheetBusy || $('#sheet-backdrop').classList.contains('show')) return;
  showAutoFinishReview(pendingAutoFinishReviews().find(session => !seenAutoFinishReviews.has(session.id)));
}

async function processAutoFinish() {
  if (autoFinishBusy || state.startingSession || discardingSessionId) return;
  const editing = $('#sheet-backdrop.show')?.querySelector('form, textarea, select, input:not([type="range"]):not([type="search"])');
  if (state.draft || sheetBusy || editing) { scheduleAutoFinish(); return; }
  const sessions = new Map(state.sessions.map(session => [session.id, session]));
  if (state.session) sessions.set(state.session.id, state.session);
  const due = [...sessions.values()].filter(session => autoFinishSession(session));
  if (!due.length) { scheduleAutoFinish(); maybeShowAutoFinishReview(); return; }
  autoFinishBusy = true;
  const liveDue = due.some(session => session.id === state.session?.id);
  if (liveDue && document.activeElement?.closest('#view-workout')) document.activeElement.blur();
  const restoreControls = liveDue ? freezeControls($$('#view-workout button, #view-workout input, #view-workout textarea')) : () => {};
  let closed = false;
  try {
    if (liveDue && state.sessionSaveStatus !== 'saved') await saveSession(true);
    else await saveQueue;
    for (const session of due) {
      const saved = await db.autoFinishSession(session.id);
      if (!saved?.finishedAt || saved.deletedAt) continue;
      state.sessions = state.sessions.map(item => item.id === saved.id ? saved : item);
      if (state.session?.id === saved.id) { hideRest(); state.session = null; }
      closed = true;
    }
    if (closed) {
      if (state.view === 'workout' && !state.session) setView('home');
      renderHome(); renderHistory(); screenWakeLock.update();
      sync.syncQuietly();
    }
  } catch (error) {
    console.error('No se pudo cerrar automáticamente.', error);
    state.sessionSaveStatus = 'error'; updateSaveStatus();
    toast('No se pudo cerrar automáticamente. Tus cambios siguen en pantalla; vuelve a intentar guardar.');
  } finally {
    autoFinishBusy = false; restoreControls(); scheduleAutoFinish();
  }
  if (closed) maybeShowAutoFinishReview();
}

function saveSession(immediate = false) {
  if (!state.session || state.session.id === discardingSessionId) return;
  clearTimeout(saveTimer);
  const session = state.session;
  const revision = ++saveRevision;
  state.sessionSaveStatus = 'saving';
  updateSaveStatus();
  const doSave = async () => {
    try {
      const snapshot = structuredClone(session);
      const writing = saveQueue.then(async () => {
        const saved = await db.putSession(snapshot, session.updatedAt);
        session.updatedAt = saved.updatedAt;
        return saved;
      });
      // La cola continúa tras un fallo; writing conserva el rechazo para el formulario.
      saveQueue = writing.then(() => undefined, () => undefined);
      const saved = await writing;
      const i = state.sessions.findIndex(s => s.id === snapshot.id);
      if (i >= 0) state.sessions[i] = saved;
      else state.sessions.push(saved);
      if (revision === saveRevision) state.sessionSaveStatus = 'saved';
    } catch (error) {
      if (revision === saveRevision) state.sessionSaveStatus = 'error';
      throw error;
    } finally {
      updateSaveStatus();
    }
  };
  if (immediate) return doSave();
  saveTimer = setTimeout(() => doSave().catch(warnSessionSave), 350);
}

/** Última sesión terminada que registró este movimiento, para mostrar referencia. */
function lastPerformance(movementId, excludeId) {
  const movement = sessionDay(state.session)?.blocks.flatMap(block => block.movements).find(item => item.id === movementId);
  if (!movement) return null;
  const choice = equipmentChoice(state.session, movement);
  const history = movementHistoryRows(movement, state.sessions.filter(previous => previous.id !== excludeId && previous.startedAt < state.session.startedAt), state.session.startedAt, sessionDay);
  for (const { session: previous, movement: original } of history) {
    if (original.reps !== movement.reps || normalizeExercise(original.note) !== normalizeExercise(movement.note)) continue;
    const values = previous.entries[original.id].map((value, index) => {
      if (typeof value !== 'string' || !recordedSet(value)) return null;
      const record = setRecord(previous, original.id, index);
      const reference = original.equipment ? original : { ...original, equipment: movement.equipment };
      const compatible = record ? comparisonKey(movement, choice) === comparisonKey(reference, record) : !previous.entries?._training && choice.variant === 'original' && choice.label === 'Habitual' && choice.unit === 'escala';
      return compatible ? value : null;
    });
    if (values.some(value => value !== null)) return { values, at: previous.startedAt };
  }
  return null;
}

/* ============================== Vistas ============================== */

function setView(name) {
  const previousView = state.view;
  state.viewScroll[state.view] = window.scrollY;
  if (state.view === 'workout' && name !== 'workout') state.workoutScroll = window.scrollY;
  state.view = name;
  const fullscreen = name === 'workout' || name === 'editor';
  $$('.view').forEach(v => v.classList.toggle('active', v.id === `view-${name}`));
  $$('.tab').forEach((tab, index) => {
    const selected = tab.dataset.view === name;
    tab.classList.toggle('active', selected);
    if (selected) {
      tab.setAttribute('aria-current', 'page');
      $('#tabbar').style.setProperty('--nav-index', index);
    } else tab.removeAttribute('aria-current');
  });
  $('#tabbar').style.display = fullscreen ? 'none' : 'flex';
  document.body.classList.toggle('in-workout', fullscreen);
  closeSheet();
  if (name !== 'workout') hideRest();
  window.scrollTo({ top: name === 'workout' ? state.workoutScroll || 0 : state.viewScroll[name] || 0 });
  resetTabbar();
  if (name !== previousView) enterView($(`#view-${name}`), 0);
  screenWakeLock.update();
}

/* ---------- Home ---------- */

const guidedPlans = [
    { title: 'Calentamiento general', equipment: 'Sin material', purpose: 'Antes de entrenar · Sube el ritmo poco a poco durante al menos 6 minutos.', moves: [
      ['Marcha en el sitio', 'full', '3 min', 'Empieza suave y acompaña cada paso con el brazo contrario.', 180],
      ['Toques de talón al frente', 'calves', '1 min', 'Alterna los talones al frente con la punta elevada y la pierna de apoyo ligeramente flexionada.', 60],
      ['Elevación alterna de rodillas', 'quads', '30 s', 'Acerca la mano contraria a la rodilla sin encorvarte.', 30],
      ['Círculos de hombros', 'shoulders', '10 por sentido', 'Sigue marchando y gira los hombros lentamente hacia delante y hacia atrás.'],
      ['Media sentadilla sin peso', 'quads', '10 repeticiones', 'Baja solo un poco, con los talones apoyados. Vuelve a subir con control.']
    ] },
    { title: 'Hombros y espalda', equipment: 'Pared', purpose: 'Movilidad de pie · Para soltar el torso después de estar sentado.', quick: true, moves: [
      ['Círculos de hombros', 'shoulders', '8 por sentido', 'Deja los brazos sueltos y dibuja círculos suaves con los hombros.'],
      ['Deslizamientos de brazos en pared', 'shoulders', '8 repeticiones', 'Apoya los antebrazos en la pared. Deslízalos hacia arriba sin arquear la espalda.'],
      ['Rotación torácica de pie', 'back', '6 por lado', 'Cruza los brazos sobre el pecho y gira el torso manteniendo la pelvis al frente.'],
      ['Inclinación lateral de tronco', 'core', '5 por lado', 'Desliza una mano por el costado del muslo sin inclinarte hacia delante. Vuelve al centro.']
    ] },
    { title: 'Equilibrio y control', equipment: 'Pared y escalón bajo', purpose: 'Estabilidad a una pierna · Usa un apoyo firme y evita las prisas.', moves: [
      ['Pasos laterales', 'glutes', '10 por lado', 'Da un paso corto al lado y acerca el otro pie sin cruzarlo. Mantén la pelvis nivelada.'],
      ['Caminata talón a punta', 'full', '8 pasos', 'Camina junto a la pared colocando el talón justo delante de los dedos del otro pie. Mira al frente.'],
      ['Equilibrio a una pierna con apoyo', 'glutes', '3 de 10 s por lado', 'Apoya los dedos en la pared. Eleva un pie y mantén las caderas a la misma altura.'],
      ['Step-up sin peso', 'quads', '5 por lado', 'Coloca todo el pie en el escalón. Sube y baja despacio con una mano cerca del apoyo.']
    ] },
    { title: 'Pliometría básica', equipment: 'Suelo firme y línea', category: 'power',
      purpose: '2 series por ejercicio · Pausa mínima de 90 s',
      moves: PLYOMETRICS.filter(item => ['catalog-power-pogo', 'catalog-power-vertical', 'catalog-power-lateral'].includes(item.id))
        .map(item => [item.name, item.muscleGroup, item.reps, item.cue]) },
    { title: 'Cadera y tobillo', equipment: 'Colchoneta', purpose: 'Fútbol · Rotación de cadera y movilidad de aductores y tobillos.', football: true, quick: true, moves: [
      ['Cambios de cadera 90/90', 'glutes', '6 por lado', 'Sentado con las manos detrás, gira ambas rodillas de un lado al otro sin forzarlas hacia el suelo.'],
      ['Rock back de aductores', 'adductors', '8 por lado', 'En cuadrupedia, extiende una pierna hacia el lado. Lleva la cadera atrás y vuelve sin redondear la espalda.'],
      ['Movilidad de flexores de cadera en media rodilla', 'quads', '6 por lado', 'Con una rodilla sobre la colchoneta, activa el glúteo de atrás y adelanta la pelvis sin arquear la espalda.'],
      ['Dorsiflexión de tobillo en media rodilla', 'calves', '8 por lado', 'Apoya una rodilla en la colchoneta. Avanza la otra en línea con el pie, sin levantar el talón, y vuelve.']
    ] },
    { title: 'Preparación lateral', equipment: 'Pared y barra fija', purpose: 'Fútbol · Apertura de cadera y transferencia de peso antes del trabajo lateral.', football: true, quick: true, moves: [
      ['Movilidad de tobillo en pared', 'calves', '8 por lado', 'Acerca la rodilla a la pared siguiendo la dirección de los dedos. Mantén el talón apoyado.'],
      ['Apertura de cadera de pie', 'glutes', '6 por lado', 'Sujétate a la pared. Eleva una rodilla, ábrela hacia fuera y vuelve sin girar el tronco.'],
      ['Balanceo lateral de pierna con apoyo', 'adductors', '8 por lado', 'Frente a la pared, apoya las manos y mueve una pierna de lado a lado con control, sin girar la pelvis.'],
      ['Zancada lateral asistida', 'adductors', '6 por lado', 'Con los pies separados y apoyo en una barra fija, lleva la cadera atrás y hacia un lado. Vuelve al centro sin forzar la profundidad.']
    ] }
];

const mobilityAlternatives = new Map([
  ['Círculos de hombros', ['Aperturas de brazos de pie', 'shoulders', '8 repeticiones', 'Abre los brazos a la altura del pecho y vuelve al centro sin elevar los hombros.']],
  ['Deslizamientos de brazos en pared', ['Flexión escapular en pared', 'shoulders', '8 repeticiones', 'Con las manos en la pared y los codos rectos, acerca y separa los omóplatos lentamente.']],
  ['Rotación torácica de pie', ['Rotación torácica en pared', 'back', '6 por lado', 'De lado a la pared, abre el brazo exterior siguiendo la mano con la mirada. Mantén la pelvis estable.']],
  ['Inclinación lateral de tronco', ['Alcance lateral por encima de la cabeza', 'core', '5 por lado', 'Eleva un brazo y alárgalo suavemente hacia el lado opuesto sin girar el torso.']],
  ['Cambios de cadera 90/90', ['Rotaciones de cadera tumbado', 'glutes', '6 por lado', 'Boca arriba, con los pies apoyados y separados, deja caer ambas rodillas suavemente hacia cada lado.']],
  ['Rock back de aductores', ['Apertura de aductores tumbado', 'adductors', '8 por lado', 'Boca arriba con las rodillas flexionadas, abre una rodilla sin girar la pelvis y vuelve al centro.']],
  ['Movilidad de flexores de cadera en media rodilla', ['Extensión de cadera en cuadrupedia', 'glutes', '6 por lado', 'Desliza un pie hacia atrás y eleva ligeramente la pierna sin arquear la espalda.']],
  ['Dorsiflexión de tobillo en media rodilla', ['Flexión de tobillo sentado', 'calves', '8 por lado', 'Con las piernas extendidas, acerca la punta del pie hacia ti y vuelve despacio.']],
  ['Movilidad de tobillo en pared', ['Movilidad de tobillo en zancada con apoyo', 'calves', '8 por lado', 'Sujétate a la barra fija. Desplaza el peso hacia el pie delantero sin levantar el talón.']],
  ['Apertura de cadera de pie', ['Cierre de cadera de pie', 'glutes', '6 por lado', 'Con apoyo en la pared, eleva la rodilla por el lado y llévala al frente con control.']],
  ['Balanceo lateral de pierna con apoyo', ['Abducción de cadera de pie con apoyo', 'glutes', '8 por lado', 'Sujétate a la pared y separa una pierna lentamente sin inclinar el tronco.']],
  ['Zancada lateral asistida', ['Transferencia lateral de peso con apoyo', 'adductors', '6 por lado', 'Con ambos pies apoyados y separados, desplaza el peso de un lado al otro sin bajar demasiado.']]
]);

function guidedBlocks(plan, id) {
  const power = plan.category === 'power';
  return plan.moves.map(([name, muscleGroup, reps, note, timer], index) => ({
    id: `${id}-block-${index}`, sets: power ? 2 : 1, rest: power ? 90 : 0, tag: power ? 'Pliometría' : 'Ejercicio',
    ...(power ? { category: 'power' } : {}),
    movements: [{ id: `${id}-move-${index}`, name, muscleGroup, reps, note, kind: 'check', ...(power ? { equipment: 'Peso corporal' } : {}), ...(timer ? { timer } : {}) }]
  }));
}

function renderQuickDay() {
  let count = 4;
  try {
    const saved = Number(localStorage.getItem('reawaken:quick-count'));
    if (Number.isInteger(saved) && saved >= 1 && saved <= 12) count = saved;
  } catch {}
  const modes = { upper: 'Tren superior', lower: 'Tren inferior', full: 'Cuerpo completo', mobility: 'Movilidad', home: 'En casa' };
  const mobility = guidedPlans.filter(plan => plan.quick);
  $('#next-slot').insertAdjacentHTML('beforeend', `<div class="cardio-quick quick-day">
    <button type="button" id="btn-quick-day" aria-expanded="false" aria-controls="quick-plan"><span class="cardio-pulse"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M13 2 3 14h8l-1 8 11-13h-9z"/></svg></span>Solo hoy<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>
    <div id="quick-plan" hidden>
      <div class="quick-count"><span>Ejercicios</span><div role="group" aria-label="Cantidad de ejercicios">
        <button type="button" data-step="-1" aria-label="Quitar un ejercicio"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"/></svg></button>
        <output id="quick-count" aria-label="Ejercicios">${count}</output>
        <button type="button" data-step="1" aria-label="Añadir un ejercicio"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14M12 5v14"/></svg></button>
      </div></div>
      <div class="quick-modes">${Object.entries(modes).map(([key, label]) => `<button type="button" data-quick-mode="${key}" aria-pressed="false">${label}</button>`).join('')}</div>
      <div id="quick-home" hidden>
        <select id="home-focus" aria-label="Enfoque en casa">${Object.entries(homeModes).map(([key, [label]]) => `<option value="${key}">${label}</option>`).join('')}</select>
        <small id="home-care"></small>
      </div>
      <div id="quick-preview" aria-live="polite"></div>
      <div id="quick-actions" hidden><button class="btn btn-ghost" id="quick-again">Otra opción</button><button class="btn btn-primary" id="quick-start">Empezar</button></div>
    </div></div>`);
  const toggle = $('#btn-quick-day');
  const panel = $('#quick-plan');
  const reveal = () => toggle.parentElement.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  toggle.onclick = () => {
    panel.hidden = !panel.hidden;
    toggle.setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden) {
      if (!$('#cardio-form').hidden) $('#btn-solo-cardio').click();
      reveal();
    }
  };
  toggle.parentElement.onkeydown = event => {
    if (event.key === 'Escape' && !panel.hidden) { toggle.click(); toggle.focus(); }
  };
  let day, mode, variation = 0;
  const steps = $$('.quick-count [data-step]');
  function updateCount() {
    $('#quick-count').value = String(count);
    for (const button of steps) button.disabled = Number(button.dataset.step) < 0 ? count === 1 : count === 12;
  }
  updateCount();
  for (const button of steps) button.onclick = () => {
    count += Number(button.dataset.step);
    updateCount();
    try { localStorage.setItem('reawaken:quick-count', String(count)); } catch {}
    if (mode) preview(mode, false, true);
  };
  const homeFocus = $('#home-focus');
  homeFocus.onchange = () => preview('home', true);
  function preview(focus, reset = false, resizing = false) {
    if (!resizing) variation = mode === focus && !reset ? variation + 1 : 0;
    const home = focus === 'home';
    if (home && mode !== 'home') homeFocus.value = 'gentle';
    $('#quick-home').hidden = !home;
    if (home) {
      $('#home-care').textContent = homeFocus.value === 'jumps'
        ? 'Solo si tu fisio autorizó el impacto. Calienta antes y evita saltos con dolor, hinchazón o inestabilidad.'
        : 'Muévete a tu ritmo. Si duele o la rodilla falla, detente.';
    }
    mode = focus;
    const id = `quick-${uid()}`;
    let sequence = home ? homePlan(homeFocus.value, variation, count) : null;
    if (focus === 'mobility') {
      const plans = Array.from({ length: Math.ceil(count / 4) }, (_, index) => mobility[(variation + index) % mobility.length]);
      sequence = plans.length === 1 ? { ...plans[0], moves: plans[0].moves.slice(0, count) } : {
        title: 'Movilidad combinada', equipment: [...new Set(plans.flatMap(plan => plan.equipment.split(' y ')).map(item => item.toLowerCase()))].join(', '),
        moves: plans.flatMap(plan => plan.moves).slice(0, count)
      };
    }
    const previousNames = resizing && day ? day.blocks.slice(0, count).map(block => block.movements[0].name) : [];
    if (home && previousNames.length) {
      const used = new Set();
      sequence.moves = sequence.moves.map((move, index) => {
        const pool = sequence.choices[index];
        const selected = pool.find(([name]) => name === previousNames[index]) || move;
        const next = used.has(selected[0]) ? pool.find(([name]) => !used.has(name)) : selected;
        used.add(next[0]);
        return next;
      });
    }
    const actions = $('#quick-actions');
    for (const button of $$('[data-quick-mode]')) button.setAttribute('aria-pressed', String(button.dataset.quickMode === focus));
    try {
      const options = { source: 'catalog', days: 1, mode: 'count', exerciseCount: Math.max(count, focus === 'full' ? 3 : 2), cardioCount: 0,
        replacements: [previousNames],
        goal: 'consistency', focus, experience: 'returning', restSeconds: state.restSeconds, preferFavorites: true, variation, idPrefix: id };
      const sources = { catalog: EXERCISE_CATALOG, routines: [], exercises: [], ratings: { ...state.exerciseRatings } };
      const blocks = sequence ? guidedBlocks(sequence, id) : generateRoutine(options, sources).days[0].blocks.slice(0, count);
      const choices = blocks.map(({ movements: [movement] }, slot) => {
        if (home) return sequence.choices[slot].map(([name]) => name);
        const alternate = mobilityAlternatives.get(movement.name);
        if (sequence && alternate && alternate[0] === previousNames[slot]) {
          const original = movement.name;
          const [name, muscleGroup, reps, note] = alternate;
          Object.assign(movement, { name, muscleGroup, reps, note });
          return [original, name];
        }
        const names = sequence ? (alternate ? [alternate[0]] : []) : movement.selection.alternatives;
        delete movement.selection;
        return [movement.name, ...names];
      });
      const subtitle = sequence ? `${sequence.football ? 'Fútbol' : sequence.title} · ${sequence.equipment}` : '';
      day = { id, quickDay: true, label: 'Solo hoy', title: modes[focus], subtitle, blocks };
      const preview = $('#quick-preview');
      const total = plural(blocks.length, 'ejercicio', 'ejercicios');
      preview.innerHTML = `<small>${home ? `${total} · Sin equipo` : sequence ? `${esc(sequence.title)} · ${esc(sequence.equipment)}` : `${total} · ${blocks.reduce((sum, block) => sum + block.sets, 0)} series`}</small>`;
      function renderMove(slot) {
        const movement = blocks[slot].movements[0];
        const names = choices[slot].filter(name => !blocks.some((block, index) => index !== slot && block.movements[0].name === name));
        const row = preview.children[slot + 1] || preview.appendChild(document.createElement('div'));
        const dose = home && /^\d+$/.test(movement.reps) ? `${movement.reps} reps` : movement.reps;
        row.innerHTML = `<span>${esc(movement.name)}<small>${sequence ? esc(dose) : `${blocks[slot].sets} × ${esc(movement.reps)} reps`}</small></span>${exerciseSearchLink(movement.name)}
          ${names.length > 1 ? `<label class="quick-swap" title="Cambiar ejercicio"><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m16 3 4 4-4 4M20 7H4m4 14-4-4 4-4M4 17h16"/></svg>
            <select aria-label="Cambiar ${esc(movement.name)}">${names.map(name => `<option${name === movement.name ? ' selected' : ''}>${esc(name)}</option>`).join('')}</select></label>` : ''}`;
        const select = row.querySelector('select');
        if (!select) return;
        select.onchange = () => {
          const name = select.value;
          if (home) {
            sequence.moves[slot] = sequence.choices[slot].find(([candidate]) => candidate === name);
            blocks[slot] = guidedBlocks(sequence, id)[slot];
          } else if (sequence) {
            const original = sequence.moves[slot];
            const [nextName, muscleGroup, reps, note] = name === original[0] ? original : mobilityAlternatives.get(original[0]);
            Object.assign(movement, { name: nextName, muscleGroup, reps, note });
          } else {
            const replacements = blocks.map((block, index) => index === slot ? name : block.movements[0].name);
            const next = generateRoutine({ ...options, replacements: [replacements] }, sources).days[0].blocks[slot];
            delete next.movements[0].selection;
            blocks[slot] = next;
          }
          blocks.forEach((block, index) => {
            if (home || index === slot || block.movements[0].muscleGroup === movement.muscleGroup) renderMove(index);
          });
          row.querySelector('select')?.focus({ preventScroll: true });
        };
      }
      blocks.forEach((block, slot) => renderMove(slot));
      actions.hidden = false;
    } catch (error) {
      day = null;
      actions.hidden = true;
      $('#quick-preview').textContent = error.message;
    }
    if (!resizing) reveal();
  }
  for (const button of $$('[data-quick-mode]')) button.onclick = () => preview(button.dataset.quickMode);
  $('#quick-again').onclick = () => preview(mode);
  $('#quick-start').onclick = () => { if (day && !state.session) startOrOpen(day.id, day); };
}

function renderSoloCardio() {
  $('#next-slot').insertAdjacentHTML('beforeend', `<div class="cardio-quick">
    <button type="button" id="btn-solo-cardio" aria-expanded="false" aria-controls="cardio-form">
      <span class="cardio-pulse"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M2 12h5l3-9 4 18 3-9h5"/></svg></span>Solo cardio
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
    </button>
    <form id="cardio-form" novalidate hidden>
      <div class="cardio-presets">${[15, 20, 30, 45, 60].map(minutes => `<button type="button" aria-label="${minutes} minutos">${minutes}</button>`).join('')}</div>
      <div class="cardio-actions">
        <label class="cardio-duration"><input id="cardio-minutes" type="number" inputmode="numeric" aria-label="Duración en minutos" required min="1" max="1440" step="1" value="30"> min</label>
        <button class="btn btn-primary" type="submit">Guardar</button>
      </div>
      <p role="alert"></p>
    </form></div>`);
  const toggle = $('#btn-solo-cardio');
  const form = $('#cardio-form');
  const panel = toggle.parentElement;
  toggle.onclick = () => {
    form.hidden = !form.hidden;
    if (!form.hidden && !$('#quick-plan').hidden) $('#btn-quick-day').click();
    toggle.setAttribute('aria-expanded', String(!form.hidden));
    if (!form.hidden) panel.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  };
  panel.onkeydown = event => {
    if (event.key === 'Escape' && !form.hidden) {
      toggle.click();
      toggle.focus();
    }
  };
  const input = $('#cardio-minutes');
  const errorText = form.querySelector('[role="alert"]');
  const presets = form.querySelectorAll('.cardio-presets button');
  function syncPresets() {
    errorText.textContent = '';
    for (const button of presets) button.setAttribute('aria-pressed', String(input.valueAsNumber === Number(button.textContent)));
  }
  input.oninput = syncPresets;
  input.onfocus = () => input.select();
  for (const button of presets) button.onclick = () => {
    input.value = button.textContent;
    syncPresets();
  };
  syncPresets();
  form.onsubmit = async event => {
    event.preventDefault();
    if (toggle.disabled || form.hidden || !form.isConnected) return;
    const minutes = input.valueAsNumber;
    if (!input.validity.valid || !Number.isInteger(minutes)) {
      errorText.textContent = 'Introduce de 1 a 1440 minutos enteros.';
      input.focus();
      return;
    }
    const now = Date.now();
    const dayId = 'solo-cardio';
    const session = { id: uid(), dayId, startedAt: now, finishedAt: now, notes: '',
      routineSnapshot: { id: dayId, title: 'Solo cardio', label: 'Cardio', blocks: [] },
      entries: { _activity: dayId, _durationMinutes: minutes } };
    const restoreControls = freezeControls([...panel.querySelectorAll('button, input')]);
    let saved;
    try {
      saved = await db.putSession(session);
    } catch {
      errorText.textContent = 'No se pudo guardar. Vuelve a intentarlo.';
      return;
    } finally {
      restoreControls();
    }
    state.sessions.push(saved);
    renderHome();
    renderHistory();
    toast(`Cardio guardado · ${minutes} min`);
    sync.syncQuietly();
  };
}

function attendanceSessions(finished) {
  const dates = new Set();
  const now = Date.now();
  return finished.filter(session => {
    const date = dateKey(session.startedAt);
    if (dates.has(date) || session.deletedAt || session.startedAt > now ||
        (!isSoloCardio(session) && !achievementProgress(session).done)) return false;
    dates.add(date);
    return true;
  });
}

function renderHome({ preserveQuick = false } = {}) {
  $('#today-date').textContent = fmtDate(Date.now());

  const h = new Date().getHours();
  const greeting = h < 12 ? 'Buenos días' : h < 19 ? 'Buenas tardes' : 'Buenas noches';
  const firstName = state.profile.name.trim().split(/\s+/)[0];
  $('#greeting').textContent = firstName ? `${greeting}, ${firstName}` : greeting;
  $('#coach-credit').textContent = [state.profile.sport, state.profile.coach ? `Coach: ${state.profile.coach}` : ''].filter(Boolean).join(' · ');
  renderInBodyReminder();

  const finished = state.sessions.filter(s => s.finishedAt);
  const unlocked = achievementState().badges.filter(badge => badge.unlocked).length;
  $('#btn-achievements').setAttribute('aria-label', `Logros: ${unlocked} desbloqueados`);
  const attendance = attendanceSessions(finished);
  $('#stat-week').textContent = `${attendance.filter(s => s.startedAt >= weekStart(Date.now())).length}/${state.profile.daysPerWeek}`;
  $('#stat-total').textContent = finished.length;
  $('#stat-streak').textContent = calcWeekStreak(attendance);
  $('#stat-streak').parentElement.title = `Racha: semanas con al menos ${plural(state.profile.daysPerWeek, 'día activo', 'días activos')}`;
  const activeName = activeRoutineRecord()?.name;
  $('#routine-heading').textContent = `${activeName || 'Tu rutina'} · ${plural(state.routine.length, 'día', 'días')}`;
  const today = new Date().toDateString();
  $('#week-strip').innerHTML = ['L', 'K', 'M', 'J', 'V', 'S', 'D'].map((label, index) => {
    const date = new Date(weekStart(Date.now()));
    date.setDate(date.getDate() + index);
    const done = finished.some(session => new Date(session.startedAt).toDateString() === date.toDateString());
    return `<div class="week-day${done ? ' done' : ''}${date.toDateString() === today ? ' today' : ''}" aria-label="${esc(fmtDate(date))}${done ? ', entrenado' : ''}"><span>${label}</span><b>${done ? '✓' : date.getDate()}</b></div>`;
  }).join('');

  // Banner de sesión en curso
  const slot = $('#resume-slot');
  if (state.session) {
    const day = sessionDay(state.session);
    const p = sessionProgress(state.session);
    slot.innerHTML = day ? `
      <button class="resume-banner" id="btn-resume" style="width:100%;text-align:left">
        <span class="pulse"></span>
        <div>
          <strong>${esc(day.label)} · ${esc(day.title)}</strong>
          <small>En curso · ${p.done}/${p.total} series · ${p.pct}%</small>
        </div>
        <svg width="8" height="14" viewBox="0 0 8 14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M1 1l6 6-6 6"/></svg>
      </button>` : '';
    if (day) $('#btn-resume').onclick = () => openWorkout(state.session.dayId);
  } else {
    const pending = pendingAutoFinishReviews();
    slot.innerHTML = pending.length ? `<button class="resume-banner" id="btn-review-auto-finish" style="width:100%;text-align:left"><div><strong>Sesión cerrada automáticamente</strong><small>${pending.length > 1 ? `${pending.length} registros por revisar` : 'Revisar o dejar así'}</small></div></button>` : '';
    if (pending.length) $('#btn-review-auto-finish').onclick = () => showAutoFinishReview(pending[0]);
  }

  const nextDayId = suggestNextDay(finished);
  const next = dayById(nextDayId);
  const focus = next ? dayFocus(next) : [];
  const exerciseCount = next?.blocks.reduce((count, block) => count + block.movements.length, 0);
  const setCount = next && totalSets(next);
  const nextSlot = $('#next-slot');
  const keepQuick = preserveQuick && !state.session && nextSlot.querySelector('.cardio-quick');
  if (keepQuick) nextSlot.querySelector(':scope > section')?.remove();
  else nextSlot.replaceChildren();
  const nextCard = !state.session && next ? `
    <section class="next-workout">
      <div class="next-kicker">Siguiente sesión · ${esc(next.label)}</div>
      <div class="next-main"><div class="next-copy"><h2>${esc(next.title)}</h2>
      ${next.subtitle || !focus.length ? `<p>${esc(next.subtitle || dayMuscleLabel(next))}</p>` : ''}
      <div class="next-numbers"><strong>${exerciseCount}<small>${exerciseCount === 1 ? 'ejercicio' : 'ejercicios'}</small></strong><strong>${setCount}<small>${setCount === 1 ? 'serie' : 'series'}</small></strong></div></div>
      <div class="next-anatomy" aria-label="Enfoque muscular orientativo">${muscleAtlas(focus)}</div></div>
      ${focus.length ? `<div class="next-focus">${focus.slice(0, 3).map(group => `<span>${MUSCLE_GROUPS[group]}</span>`).join('')}</div>` : ''}
      <button class="btn btn-primary" id="btn-start-next"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>Empezar entrenamiento</button>
    </section>` : !state.session && !next ? (state.routineConflict ? `<section class="next-workout"><h2>Elige tu rutina activa</h2><p>Hay más de un plan activo. Tu historial se conserva.</p><button class="btn btn-primary" id="home-setup">Elegir rutina</button></section>` : `<section class="home-plan"><h2>Tu rutina</h2><button class="text-action" id="home-setup">Perfil y ajustes</button><button class="btn btn-primary" id="home-import">Importar PDF o texto</button><button class="btn btn-ghost" id="home-explore">Explorar</button></section>`) : '';
  nextSlot.insertAdjacentHTML('afterbegin', nextCard);
  if ($('#btn-start-next')) $('#btn-start-next').onclick = () => startOrOpen(nextDayId);
  if (!state.session && !keepQuick) { renderSoloCardio(); renderQuickDay(); }
  if ($('#home-import')) $('#home-import').onclick = openImportRoutine;
  if ($('#home-explore')) $('#home-explore').onclick = () => openRoutineCatalog('explore');
  $('#routine-heading').hidden = !state.routine.length;
  if ($('#home-setup')) $('#home-setup').onclick = state.routineConflict ? openRoutineCatalog : openPersonalSetup;

  renderRoutineAlert();

  $('#day-list').innerHTML = state.routine.map((day, dayIndex) => {
    const last = finished.filter(s => s.dayId === day.id).sort((a, b) => b.startedAt - a.startedAt)[0];
    const lastTxt = last
      ? `Última vez <em>${fmtDate(last.startedAt, { day: 'numeric', month: 'short' })}</em>`
      : 'Sin registros';
    const count = finished.filter(s => s.dayId === day.id).length;
        const currentWeek = new Date(weekStart(Date.now()));
        const nextWeek = new Date(currentWeek);
        nextWeek.setDate(nextWeek.getDate() + 7);
        const weeklyLast = finished.filter(session => session.dayId === day.id && session.startedAt >= currentWeek.getTime() && session.startedAt < nextWeek.getTime()).sort((first, second) => second.startedAt - first.startedAt)[0];
        const pct = weeklyLast ? sessionProgress(weeklyLast).pct : 0;
    const circ = 2 * Math.PI * 16;
        const ring = weeklyLast ? `
          <svg class="ring" width="42" height="42" viewBox="0 0 42 42" role="img" aria-label="Esta semana: ${pct}% completado">
            <circle class="bg" cx="21" cy="21" r="16"/>
            <circle class="fg" cx="21" cy="21" r="16" stroke-dasharray="${circ}" stroke-dashoffset="${circ * (1 - pct / 100)}"/>
          </svg>` : '';
    return `
      <button class="day-card" data-day="${day.id}">
        <div class="row">
          <span class="day-index" aria-hidden="true">${String(dayIndex + 1).padStart(2, '0')}</span>
          <div style="flex:1;min-width:0">
            <div class="label">${esc(day.label)}${day.id === nextDayId ? '<span class="next-badge">Siguiente</span>' : ''}</div>
            <h3>${esc(day.title)}</h3>
            <p>${esc(day.subtitle || dayMuscleLabel(day))}</p>
          </div>${ring}
        </div>
        <div class="meta">
          <span>${totalSets(day)} series</span>
          <span>${lastTxt}</span>
          <span>${count}×</span>
        </div>
      </button>`;
  }).join('');

  $$('.day-card').forEach(c => { c.onclick = () => startOrOpen(c.dataset.day); });
}

/** Siguiente día de la rotación según el último entrenamiento cerrado. */
function suggestNextDay(finished) {
  if (state.session) return state.session.dayId;
  if (!state.routine.length) return null;
  const last = finished.filter(session => !isSoloCardio(session) && !session.routineSnapshot?.quickDay).sort((a, b) => b.startedAt - a.startedAt)[0];
  if (!last) return dayById(PROFILE.firstDayId)?.id || state.routine[0]?.id;
  const i = state.routine.findIndex(d => d.id === last.dayId);
  return state.routine[(i + 1) % state.routine.length].id;
}

/**
 * La racha se cuenta por semanas cumplidas, no por días seguidos: el plan tiene
 * 2 días de descanso, así que una racha diaria se rompería siempre.
 * La semana en curso no rompe la racha mientras no termine.
 */

function weekStart(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}

function calcWeekStreak(finished) {
  if (!finished.length) return 0;
  const byWeek = new Map();
  for (const s of finished) {
    const k = weekStart(s.startedAt);
    byWeek.set(k, (byWeek.get(k) || 0) + 1);
  }
  const cursor = new Date(weekStart(Date.now()));
  let streak = 0;
  if ((byWeek.get(cursor.getTime()) || 0) >= state.profile.daysPerWeek) streak++;
  cursor.setDate(cursor.getDate() - 7);
  while ((byWeek.get(cursor.getTime()) || 0) >= state.profile.daysPerWeek) {
    streak++;
    cursor.setDate(cursor.getDate() - 7);
  }
  return streak;
}

/* ---------- Entreno ---------- */

async function startOrOpen(dayId, daySnapshot) {
  if (state.startingSession || autoFinishBusy) return;
  state.startingSession = true;
  try {
  if (state.session && state.session.dayId !== dayId) {
    const day = sessionDay(state.session);
    const ok = await confirmSheet({
      title: 'Tienes una sesión abierta',
      body: `${day?.label || 'Tu entrenamiento'} · ${day?.title || 'Sesión anterior'} sigue en curso. Empezar otra descartará la sesión abierta.`,
      confirm: 'Empezar la nueva',
      cancel: 'Seguir la actual'
    });
    if (!ok) return openWorkout(state.session.dayId);
    await db.deleteSession(state.session.id);
    state.sessions = state.sessions.filter(s => s.id !== state.session.id);
    state.session = null;
  }
  if (!state.session) {
    state.session = newSession(dayId, daySnapshot);
    await saveSession(true);
  }
  openWorkout(dayId);
  scheduleAutoFinish();
  } catch (error) {
    toast(error.message || 'No se pudo abrir el entrenamiento');
  } finally {
    state.startingSession = false;
  }
}

function openWorkout(dayId) {
  const day = state.session?.dayId === dayId ? sessionDay(state.session) : dayById(dayId);
  if (!day) return toast('Ese día ya no existe en tu rutina');
  if (!state.session.routineSnapshot) state.session.routineSnapshot = JSON.parse(JSON.stringify(day));
  if (ensureEntries(state.session, day)) saveSession(true)?.catch(warnSessionSave);
  $('#wh-name').textContent = `${day.label} · ${day.title}`;
  renderBlocks(day);
  updateWorkoutHeader();
  updateNotesButton();
  setView('workout');
}

function renderBlocks(day) {
  const s = state.session;
  trainingUI.seedChoices(s, day);
  const focus = dayFocus(day);
  const unassigned = day.blocks.flatMap(block => block.movements).filter(movement => exerciseFocus(movement) === 'none').length;
  $('#blocks').innerHTML = `<section class="workout-focus" aria-label="Enfoque orientativo de esta sesión"><div><span class="eyebrow">${esc(day.label)} · Enfoque</span><h2>${esc(day.subtitle || day.title)}</h2><p>${focus.map(group => MUSCLE_GROUPS[group]).join(' · ') || 'Sin grupos asignados'}${unassigned ? `<br><span class="focus-unassigned">${unassigned} sin clasificar</span>` : ''}</p></div><div class="workout-atlas">${muscleAtlas(focus)}</div></section>` + day.blocks.map((block, blockIndex) => {
    const movesHtml = block.movements.map(mv => {
      const vals = s.entries[mv.id] || [];
      const last = lastPerformance(mv.id, s.id);
      const setsHtml = Array.from({ length: block.sets }, (_, i) => {
        if (mv.kind === 'weight') {
          const v = typeof vals[i] === 'string' ? vals[i] : '';
          const ph = last?.values[i] ?? last?.values.find(value => value !== null) ?? '–';
          const best = personalBestForSet(s, mv, i, state.sessions, sessionDay);
          const isPr = best !== null && parseFloat(v) > best;
            return `<div class="set${v ? ' filled' : ''}${isPr ? ' pr' : ''}" data-mid="${mv.id}" data-idx="${i}" data-best="${best ?? ''}">
              <span class="n">${i + 1}</span>
              ${trainingUI.repsInput(s, mv, i)}
              <input inputmode="decimal" enterkeyhint="done" autocomplete="off" value="${esc(v)}" placeholder="${esc(ph && !/^[–—-]$/.test(ph) ? ph : 'Peso')}" aria-label="Serie ${i + 1} peso" />
            </div>`;
        }
        const on = vals[i] === true;
        return `<button class="set check-set${on ? ' filled' : ''}" data-mid="${mv.id}" data-idx="${i}" aria-pressed="${on}" aria-label="Serie ${i + 1}">
            <span class="n">${i + 1}</span>
            <span class="mark"><svg viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 13l4 4L19 7"/></svg></span>
          </button>`;
      }).join('');

      return `
        <div class="movement">
          <div class="mv-heading-row">
          <button class="mv-head" data-muscle="${esc(mv.id)}" aria-label="Ver enfoque muscular de ${esc(mv.name)}">
            <div class="mv-name">${esc(mv.name)}</div>
            <div class="mv-subline"><span>${MUSCLE_GROUPS[exerciseFocus(mv)]}</span><span class="mv-reps">${esc(mv.reps)}${/^\d+$/.test(mv.reps) && !mv.timer ? ' reps' : ''}</span></div>
          </button>
          <button class="icon-btn mv-history" data-history="${esc(mv.id)}" aria-label="Historial de ${esc(mv.name)}" title="Historial del ejercicio"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg></button>
          ${exerciseSearchLink(mv.name)}
          </div>
          ${mv.timer ? `<button class="mv-timer" data-timer="${mv.timer}" data-timer-name="${esc(mv.name)}">
              <svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5z"/></svg>
              Cronometrar ${mv.timer} s
            </button>` : ''}
          ${mv.note ? `<div class="mv-note">${esc(mv.note)}</div>` : ''}
          ${last ? `<div class="mv-last">Última vez: <b>${esc(last.values.map(value => value ?? '–').join(' · '))}</b></div>` : ''}
          <div class="sets">${setsHtml}</div>
          <div data-training-extra="${esc(mv.id)}">${trainingUI.extras(s, mv, block)}</div>
          ${(mv.kind === 'weight' || (block.rest > 0 && jumpsByName.has(movementNameKey(mv.name)))) && (block.rest ?? state.restSeconds) > 0 ? `<button class="mv-rest" data-seconds="${block.rest ?? state.restSeconds}" aria-label="Descansar después de ${esc(mv.name)}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="13" r="8"/><path d="M12 8v5l3 2M9 2h6"/></svg>Descansar ${block.rest ?? state.restSeconds} s</button>` : ''}
        </div>`;
    }).join('');

    const single = block.movements.length === 1;
    const title = block.tag && block.tag !== 'Ejercicio' ? block.tag : single ? '' : `Grupo de ${block.movements.length} ejercicios`;
    const inlineFloor = single && !title && block.floor && !block.rest;
    const floor = block.floor ? `<span class="floor">Piso ${esc(block.floor)}</span>` : '';
    return `
      <div class="block${single ? ' block-single' : ''}" data-block="${block.id}">
        <div class="block-divider"><span class="block-number">${String(blockIndex + 1).padStart(2, '0')}</span>${title ? `<h2>${esc(title)}</h2>` : inlineFloor ? floor : ''}<span class="block-status">Pendiente</span></div>
        ${inlineFloor || (single && !block.floor && (!block.rest || block.movements[0].kind === 'weight' || jumpsByName.has(movementNameKey(block.movements[0].name)))) ? '' : `<div class="block-head">
          ${floor}
          ${block.rest ? `<span class="floor neutral">Descanso ${block.rest} s</span>` : ''}
          ${single ? '' : `<span class="sets-badge">${plural(block.sets, 'serie', 'series')} por ejercicio</span>`}
        </div>`}
        ${block.note ? `<div class="block-note">${esc(block.note)}</div>` : ''}
        ${movesHtml}
      </div>`;
  }).join('');

  bindSetHandlers(day);
  $('#blocks .workout-focus').insertAdjacentHTML('afterend', trainingUI.workoutNote(day));
  trainingUI.bind(day);
  day.blocks.forEach(b => updateBlockState(b));
}

function bindSetHandlers(day) {
  $$('#blocks [data-muscle]').forEach(button => {
    button.onclick = () => openExerciseInfo(day.blocks.flatMap(block => block.movements).find(movement => movement.id === button.dataset.muscle));
  });
  $$('#blocks .mv-rest').forEach(button => {
    button.onclick = () => startRest(Number(button.dataset.seconds));
  });
  $$('#blocks [data-history]').forEach(btn => {
    btn.onclick = () => openMovementHistory(btn.dataset.history);
  });

  $$('#blocks .mv-timer').forEach(btn => {
    btn.onclick = () => {
      haptic();
      startCountdown(+btn.dataset.timer, btn.dataset.timerName, '¡Tiempo! Siguiente ejercicio', true);
    };
  });

  $$('#blocks .set input:not([data-reps])').forEach(input => {
    const cell = input.closest('.set');
    let wasRecorded = recordedSet(input.value);
    input.addEventListener('focus', () => { wasRecorded = recordedSet(input.value); });
    input.addEventListener('input', () => {
      let v = input.value.replace(',', '.').replace(/[^0-9.]/g, '');
      const parts = v.split('.');
      if (parts.length > 2) v = parts[0] + '.' + parts.slice(1).join('');
      if (v.length > 6) v = v.slice(0, 6);
      input.value = v;
      state.session.entries[cell.dataset.mid][+cell.dataset.idx] = v;
      if (!wasRecorded) noteLastSet(cell, recordedSet(v));
      const movement = day.blocks.flatMap(block => block.movements).find(item => item.id === cell.dataset.mid);
      trainingUI.updateInlineRecord(state.session, movement, +cell.dataset.idx, cell.querySelector('[data-reps]')?.value);
      cell.classList.toggle('filled', v.trim() !== '');

      updatePersonalRecords(cell.dataset.mid, true);

      saveSession();
      trainingUI.refreshAdvice(day, cell.dataset.mid);
      updateWorkoutHeader();
      updateBlockState(findBlock(day, cell.dataset.mid));
    });
    input.addEventListener('blur', () => {
      if (wasRecorded && !recordedSet(input.value)) noteLastSet(cell, false);
      saveSession(true)?.catch(warnSessionSave);
      if (!wasRecorded && recordedSet(input.value)) startRest(currentRestFor(day, cell.dataset.mid));
      wasRecorded = recordedSet(input.value);
      trainingUI.refreshAdvice(day, cell.dataset.mid);
    });
    input.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || !recordedSet(input.value)) return;
      event.preventDefault();
      input.blur();
    });
  });

  $$('#blocks .check-set').forEach(btn => {
    btn.addEventListener('click', () => {
      const arr = state.session.entries[btn.dataset.mid];
      const i = +btn.dataset.idx;
      arr[i] = !arr[i];
      noteLastSet(btn, arr[i]);
      btn.classList.toggle('filled', arr[i]);
      btn.setAttribute('aria-pressed', String(arr[i]));
      haptic();
      saveSession(true)?.catch(warnSessionSave);
      updateWorkoutHeader();
      updateBlockState(findBlock(day, btn.dataset.mid));
      if (arr[i]) startRest(currentRestFor(day, btn.dataset.mid));
    });
  });
}

function findBlock(day, movementId) {
  return day.blocks.find(b => b.movements.some(m => m.id === movementId));
}

function currentRestFor(day, movementId) {
  return findBlock(day, movementId)?.rest ?? state.restSeconds;
}

function updateBlockState(block) {
  if (!block) return;
  const el = document.querySelector(`.block[data-block="${block.id}"]`);
  if (!el) return;
  const complete = block.movements.every(mv =>
    (state.session.entries[mv.id] || []).slice(0, block.sets).every(recordedSet)
  );
  el.classList.toggle('complete', complete);
  const done = block.movements.reduce((sum, movement) => sum + (state.session.entries[movement.id] || []).slice(0, block.sets).filter(recordedSet).length, 0);
  el.querySelector('.block-status').textContent = complete ? 'Completado' : `${done}/${plural(block.sets * block.movements.length, 'serie', 'series')}`;
}

function updateWorkoutHeader() {
  const p = sessionProgress(state.session);
  $('#wh-progress').style.width = `${p.pct}%`;
  const mins = fmtDuration(Date.now() - state.session.startedAt);
  $('#wh-sub').textContent = `${p.done}/${plural(p.total, 'serie', 'series')} · ${p.pct}% · ${mins}`;
  updateSaveStatus();
}

/* ---------- Temporizador (descanso y ejercicios cronometrados) ---------- */

const REST_CIRC = 2 * Math.PI * 19;
let countdownAudio = null;
let countdownHideTimeout = null;
const countdownTones = new Set();
let previousAudioType = null;

function restoreAudioType() {
  if (previousAudioType === null) return;
  try { navigator.audioSession.type = previousAudioType; } catch {}
  previousAudioType = null;
}

function stopCountdownSound() {
  for (const oscillator of countdownTones) {
    try { oscillator.stop(); } catch {}
  }
  countdownTones.clear();
  restoreAudioType();
}

function prepareCountdownAudio() {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    if (state.multimediaAudio && navigator.audioSession) {
      try {
        if (previousAudioType === null) previousAudioType = navigator.audioSession.type;
        navigator.audioSession.type = 'playback';
      } catch {}
    }
    if (!countdownAudio || countdownAudio.state === 'closed') countdownAudio = new AudioContextClass();
    if (countdownAudio.state !== 'running') return countdownAudio.resume().catch(() => { restoreAudioType(); });
  } catch { restoreAudioType(); }
}

function playCountdownSound() {
  if (countdownAudio?.state !== 'running') { restoreAudioType(); return; }
  try {
    for (let tone = 0; tone < 3; tone++) {
      const oscillator = countdownAudio.createOscillator();
      const gain = countdownAudio.createGain();
      const now = countdownAudio.currentTime + tone * 0.65;
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(880, now);
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(0.06, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
      gain.gain.linearRampToValueAtTime(0, now + 0.5);
      oscillator.connect(gain);
      gain.connect(countdownAudio.destination);
      countdownTones.add(oscillator);
      oscillator.onended = () => {
        oscillator.disconnect(); gain.disconnect();
        if (countdownTones.delete(oscillator) && !countdownTones.size) restoreAudioType();
      };
      oscillator.start(now);
      oscillator.stop(now + 0.5);
    }
  } catch { stopCountdownSound(); }
}

function startCountdown(seconds, title, doneMsg, soundOnComplete = false) {
  seconds = Math.min(7200, Math.max(1, Math.round(Number(seconds) || 1)));
  stopCountdownSound();
  if (soundOnComplete) prepareCountdownAudio();
  clearTimeout(countdownHideTimeout);
  state.rest.total = seconds;
  state.rest.left = seconds;
  state.rest.title = title;
  state.rest.endsAt = Date.now() + seconds * 1000;
  state.rest.doneMsg = doneMsg;
  state.rest.soundOnComplete = soundOnComplete;
  state.rest.running = true;
  state.rest.paused = false;
  clearInterval(state.rest.id);
  $('#rt-title').textContent = title;
  $('#rest-timer').dataset.mode = soundOnComplete ? 'exercise' : 'rest';
  $('#rt-presets').hidden = soundOnComplete;
  $('#rt-toggle').disabled = false;
  $('#rest-timer').inert = false;
  $('#rest-timer').classList.add('show');
  document.body.classList.add('timer-visible');
  paintRest();
  state.rest.id = setInterval(tickCountdown, 200);
}

function tickCountdown() {
  if (!state.rest.running || state.rest.paused) return;
  state.rest.left = Math.max(0, Math.ceil((state.rest.endsAt - Date.now()) / 1000));
  paintRest();
  if (state.rest.left > 0) return;
  state.rest.running = false;
  clearInterval(state.rest.id);
  $('#rt-label').textContent = state.rest.doneMsg;
  $('#rt-toggle').disabled = true;
  if (state.rest.soundOnComplete) playCountdownSound();
  countdownHideTimeout = setTimeout(hideRest, 3500);
}

function toggleCountdown() {
  if (!state.rest.running) return;
  if (state.rest.paused) {
    if (state.rest.soundOnComplete) prepareCountdownAudio();
    state.rest.endsAt = Date.now() + state.rest.remainingMs;
    state.rest.paused = false;
  } else {
    tickCountdown();
    if (!state.rest.running) return;
    state.rest.remainingMs = Math.max(0, state.rest.endsAt - Date.now());
    state.rest.paused = true;
  }
  paintRest();
}

function startRest(seconds) {
  if (seconds <= 0) return;
  startCountdown(seconds, 'Descanso', '¡Listo! Siguiente serie');
}

function paintRest() {
  const seconds = Math.max(0, state.rest.left);
  $('#rt-num').textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  $('#rt-label').textContent = state.rest.paused ? 'En pausa' : state.rest.left > 0 ? `de ${state.rest.total} s` : '¡Listo!';
  $('#rt-toggle').setAttribute('aria-label', state.rest.paused ? 'Reanudar temporizador' : 'Pausar temporizador');
  $('#rt-toggle').setAttribute('title', state.rest.paused ? 'Reanudar' : 'Pausar');
  $('#rt-toggle').classList.toggle('paused', !!state.rest.paused);
  const ratio = Math.max(0, state.rest.left) / state.rest.total;
  $('#rt-arc').style.strokeDashoffset = String(REST_CIRC * (1 - ratio));
}

function hideRest() {
  stopCountdownSound();
  clearInterval(state.rest.id);
  clearTimeout(countdownHideTimeout);
  state.rest.running = false;
  state.rest.paused = false;
  $('#rest-timer').classList.remove('show');
  document.body.classList.remove('timer-visible');
  $('#rest-timer').inert = true;
}

/* ---------- Historial ---------- */

const dateKey = timestamp => {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};
const historyState = { mode: 'calendar', month: new Date(new Date().getFullYear(), new Date().getMonth(), 1), selected: dateKey(Date.now()) };

function historyCalendar(finished) {
  const month = historyState.month;
  const monthCount = finished.filter(session => new Date(session.startedAt).getFullYear() === month.getFullYear() && new Date(session.startedAt).getMonth() === month.getMonth()).length;
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const offset = (first.getDay() + 6) % 7;
  const counts = new Map();
  finished.forEach(session => {
    const key = dateKey(session.startedAt);
    counts.set(key, (counts.get(key) || 0) + 1);
  });
  const cells = Array.from({ length: 42 }, (_, index) => {
    const date = new Date(month.getFullYear(), month.getMonth(), index - offset + 1, 12);
    const key = dateKey(date);
    const count = counts.get(key) || 0;
    const current = date.getMonth() === month.getMonth();
    return `<button class="calendar-day${current ? '' : ' adjacent'}${key === dateKey(Date.now()) ? ' today' : ''}${count ? ' trained' : ''}" data-history-date="${key}" aria-pressed="${key === historyState.selected}" aria-label="${esc(fmtDate(date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))}, ${plural(count, 'sesión', 'sesiones')}" ${key === dateKey(Date.now()) ? 'aria-current="date"' : ''}><span>${date.getDate()}</span><i aria-hidden="true">${count > 1 ? count : count ? '•' : ''}</i></button>`;
  }).join('');
  return `<section class="history-calendar" aria-label="Calendario de entrenamientos">
    <div class="calendar-heading">
      <button class="icon-btn" data-month-step="-1" aria-label="Mes anterior" title="Mes anterior"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m15 6-6 6 6 6"/></svg></button>
      <label class="calendar-month"><span>${esc(fmtDate(month, { month: 'long', year: 'numeric' }))}</span><input type="month" id="history-month" value="${dateKey(month).slice(0, 7)}" min="1900-01" max="2100-12" aria-label="Elegir mes y año" /></label>
      <button class="icon-btn" data-month-step="1" aria-label="Mes siguiente" title="Mes siguiente"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m9 6 6 6-6 6"/></svg></button>
    </div>
    <div class="calendar-grid"><div class="calendar-weekday" aria-label="Lunes">L</div><div class="calendar-weekday" aria-label="Martes">K</div><div class="calendar-weekday" aria-label="Miércoles">M</div><div class="calendar-weekday">J</div><div class="calendar-weekday">V</div><div class="calendar-weekday">S</div><div class="calendar-weekday">D</div>${cells}</div>
    <div class="calendar-footer"><span>${monthCount} ${monthCount === 1 ? 'sesión' : 'sesiones'} este mes</span><button id="history-today">Hoy</button></div>
  </section>`;
}

function annualActivityHtml(finished) {
  const year = historyState.activityYear || new Date().getFullYear();
  const sessions = finished.filter(session => new Date(session.startedAt).getFullYear() === year);
  const counts = new Map();
  for (const session of sessions) {
    const key = dateKey(session.startedAt);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return `<details class="annual-activity" id="annual-activity" ${historyState.activityOpen ? 'open' : ''}><summary>Tu año de entrenamiento <span>${plural(sessions.length, 'sesión', 'sesiones')}</span></summary>
    <div><div class="activity-year-controls"><button class="icon-btn" data-activity-step="-1" aria-label="Año anterior" ${year <= 1900 ? 'disabled' : ''}>‹</button><label><span class="eyebrow">Actividad anual</span><input id="activity-year" type="number" min="1900" max="2100" step="1" value="${year}" aria-label="Año de actividad"></label><button class="icon-btn" data-activity-step="1" aria-label="Año siguiente" ${year >= 2100 ? 'disabled' : ''}>›</button></div>
    <p class="training-caption">${plural(counts.size, 'día activo', 'días activos')}. Toca un mes para abrir sus registros.</p><div class="activity-months">${Array.from({ length: 12 }, (_, month) => {
      const first = new Date(year, month, 1, 12), days = new Date(year, month + 1, 0).getDate();
      const prefix = `${year}-${String(month + 1).padStart(2, '0')}`;
      const total = sessions.filter(session => new Date(session.startedAt).getMonth() === month).length;
      const cells = Array.from({ length: (first.getDay() + 6) % 7 }, () => '<i class="activity-spacer"></i>').join('') +
        Array.from({ length: days }, (_, index) => {
          const key = `${prefix}-${String(index + 1).padStart(2, '0')}`;
          return `<i data-activity-day="${key}" data-count="${Math.min(3, counts.get(key) || 0)}"></i>`;
        }).join('');
      return `<button class="activity-month" data-activity-month="${prefix}" aria-label="${esc(fmtDate(first, { month: 'long', year: 'numeric' }))}, ${plural(total, 'sesión', 'sesiones')}"><strong>${esc(fmtDate(first, { month: 'short' }))}</strong><span class="activity-dots" aria-hidden="true">${cells}</span><small>${plural(total, 'sesión', 'sesiones')}</small></button>`;
    }).join('')}</div></div></details>`;
}

function renderHistory() {
  const finished = state.sessions.filter(s => s.finishedAt).sort((a, b) => b.startedAt - a.startedAt);
  $('#history-sub').textContent = finished.length
    ? `${finished.length} ${finished.length === 1 ? 'sesión completada' : 'sesiones completadas'}`
    : 'Aún sin entrenamientos';

  const slot = $('#history-slot');
  const calendar = historyState.mode === 'calendar';
  const period = calendar ? finished.filter(session => dateKey(session.startedAt).slice(0, 7) === dateKey(historyState.month).slice(0, 7)) : finished;
  const minutes = Math.round(period.reduce((total, session) => total + sessionDuration(session), 0) / 60000);
  const summary = `<div class="history-totals" aria-label="${calendar ? 'Resumen del mes' : 'Resumen completo'}"><div><strong>${period.length}</strong><span>Sesiones${calendar ? ' del mes' : ''}</span></div><div><strong>${new Set(period.map(session => dateKey(session.startedAt))).size}</strong><span>Días activos</span></div><div><strong>${minutes}</strong><span>Minutos</span></div></div>`;
  const visible = calendar ? finished.filter(session => dateKey(session.startedAt) === historyState.selected) : finished;
  slot.innerHTML = `${summary}<div class="history-switch seg" role="group" aria-label="Vista del historial"><button data-history-mode="calendar" class="${calendar ? 'on' : ''}" aria-pressed="${calendar}">Calendario</button><button data-history-mode="list" class="${calendar ? '' : 'on'}" aria-pressed="${!calendar}">Todas las sesiones</button></div>
    <button class="history-progress" id="history-exercises">Progreso por ejercicio<span aria-hidden="true">›</span></button>
    ${calendar ? historyCalendar(finished) : ''}
    <h2 class="section-title history-date" id="history-date-title">${calendar ? esc(fmtDate(new Date(`${historyState.selected}T12:00:00`), { weekday: 'long', day: 'numeric', month: 'long' })) : 'Sesiones completadas'}</h2>
    <div aria-labelledby="history-date-title">${visible.length ? `<div class="list-card">${visible.map(s => {
    const day = sessionDay(s);
    const p = sessionProgress(s);
    const dur = s.finishedAt ? fmtDuration(sessionDuration(s)) : '';
    const sessionYear = new Date(s.startedAt).getFullYear();
    const when = calendar ? new Date(s.startedAt).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })
      : `${fmtDate(s.startedAt, { weekday: 'long' })}${sessionYear === new Date().getFullYear() ? '' : ` · ${sessionYear}`}`;
    return `
      <button class="history-item" data-session="${esc(s.id)}" style="width:100%;background:none">
        <span class="history-stamp" aria-hidden="true"><b>${new Date(s.startedAt).getDate()}</b><small>${esc(fmtDate(s.startedAt, { month: 'short' }))}</small></span>
        <span class="hi-body">
          <strong>${esc(day?.title || 'Sesión')}</strong>
          <small>${when} · ${dur}</small>
        </span>
        <span class="hi-pct" style="color:${p.pct >= 80 ? 'var(--green)' : 'var(--text-2)'}">${isSoloCardio(s) ? '›' : day ? `${p.pct}%` : 'Ver'}</span>
      </button>`;
  }).join('')}</div>` : `<div class="history-empty"><p>${calendar ? 'Sin sesiones este día.' : 'Aún no hay sesiones completadas.'}</p></div>`}</div>
    ${annualActivityHtml(finished)}`;

  $$('.history-item').forEach(el => { el.onclick = () => showSessionDetail(el.dataset.session); });
  $('#history-exercises').onclick = openExerciseProgress;
  const activity = $('#annual-activity');
  activity.ontoggle = () => { if (activity.isConnected) historyState.activityOpen = activity.open; };
  const changeYear = year => {
    if (!Number.isInteger(year) || year < 1900 || year > 2100) {
      toast('Elige un año entre 1900 y 2100.');
      $('#activity-year').value = historyState.activityYear || new Date().getFullYear();
      return;
    }
    historyState.activityYear = year;
    historyState.activityOpen = true;
    renderHistory();
    $('#activity-year').focus({ preventScroll: true });
  };
  $('#activity-year').onchange = event => changeYear(Number(event.target.value));
  $$('[data-activity-step]').forEach(button => {
    button.onclick = () => changeYear((historyState.activityYear || new Date().getFullYear()) + Number(button.dataset.activityStep));
  });
  $$('[data-activity-month]').forEach(button => {
    button.onclick = () => {
      const month = button.dataset.activityMonth;
      historyState.mode = 'calendar';
      historyState.month = new Date(`${month}-01T12:00:00`);
      const recent = finished.find(session => dateKey(session.startedAt).startsWith(month));
      historyState.selected = recent ? dateKey(recent.startedAt) : `${month}-01`;
      historyState.activityOpen = false;
      renderHistory();
      $('#history-month').focus({ preventScroll: true });
    };
  });
  slot.onkeydown = event => {
    const button = event.target.closest('[data-history-date]');
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    if (!button || !step) return;
    event.preventDefault();
    const date = new Date(`${button.dataset.historyDate}T12:00:00`);
    date.setDate(date.getDate() + step);
    if (date.getFullYear() < 1900 || date.getFullYear() > 2100) return;
    historyState.month = new Date(date.getFullYear(), date.getMonth(), 1);
    historyState.selected = dateKey(date);
    renderHistory();
    $(`[data-history-date="${historyState.selected}"]`)?.focus({ preventScroll: true });
  };
  $$('[data-history-mode]').forEach(button => {
    button.onclick = () => { historyState.mode = button.dataset.historyMode; renderHistory(); $(`[data-history-mode="${historyState.mode}"]`).focus({ preventScroll: true }); };
  });
  $$('[data-history-date]').forEach(button => {
    button.onclick = () => {
      historyState.selected = button.dataset.historyDate;
      const selected = new Date(`${historyState.selected}T12:00:00`);
      historyState.month = new Date(selected.getFullYear(), selected.getMonth(), 1);
      renderHistory();
      $(`[data-history-date="${historyState.selected}"]`)?.focus({ preventScroll: true });
    };
  });
  $$('[data-month-step]').forEach(button => {
    button.onclick = () => {
      const target = new Date(historyState.month.getFullYear(), historyState.month.getMonth() + Number(button.dataset.monthStep), 1);
      if (target.getFullYear() < 1900 || target.getFullYear() > 2100) return;
      historyState.month = target;
      historyState.selected = dateKey(target);
      renderHistory();
      $(`[data-month-step="${button.dataset.monthStep}"]`)?.focus({ preventScroll: true });
    };
  });
  if ($('#history-month')) $('#history-month').onchange = event => {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(event.target.value) || !event.target.validity.valid) return;
    historyState.month = new Date(`${event.target.value}-01T12:00:00`);
    historyState.selected = dateKey(historyState.month);
    renderHistory();
    $('#history-month').focus({ preventScroll: true });
  };
  if ($('#history-today')) $('#history-today').onclick = () => {
    historyState.month = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    historyState.selected = dateKey(Date.now());
    renderHistory();
    $('#history-today').focus({ preventScroll: true });
  };
}

function showSessionDetail(id) {
  const s = state.sessions.find(x => x.id === id);
  if (!s) return;
  const day = sessionDay(s);
  const p = sessionProgress(s);

  const blocks = day?.blocks || [{ sets: 0, movements: Object.keys(s.entries || {}).filter(key => !key.startsWith('_')).map((key, index) => ({ id: key, name: `Ejercicio ${index + 1}`, kind: (s.entries[key] || []).some(value => typeof value === 'string') ? 'weight' : 'check' })) }];
  const rows = blocks.map((block, index) => `<section class="session-block"><h3>${esc(block.tag || `Bloque ${index + 1}`)}${block.floor ? ` · Piso ${esc(block.floor)}` : ''}</h3><p class="session-block-meta">${block.sets ? `${block.sets} ${block.sets === 1 ? 'serie' : 'series'}` : 'Registros disponibles'}${block.rest ? ` · Descanso ${block.rest} s` : ''}</p>${block.note ? `<p class="session-note">${esc(block.note)}</p>` : ''}${block.movements.map(mv => {
    const vals = s.entries[mv.id] || [];
    const sets = Array.from({ length: Math.max(block.sets, vals.length) }, (_, setIndex) => {
      const value = vals[setIndex];
      const done = recordedSet(value);
      const record = setRecord(s, mv.id, setIndex);
      const context = record ? [
        Number.isInteger(record.reps) ? `${record.reps} reps${record.repsSource === 'plan' ? ' del plan' : ''}` : null,
        record.label && record.label !== 'Habitual' ? record.label : null,
        Number.isInteger(record.rir) ? `${record.rir === 3 ? '3+' : record.rir} en reserva` : null,
        record.discomfort ? 'Molestia' : null
      ].filter(Boolean).join(' · ') : done ? 'Registrada' : 'Sin registrar';
      return `<div class="session-set${done ? ' done' : ''}"><small>Serie ${setIndex + 1}</small><b>${mv.kind === 'weight' ? done ? esc(value) : '—' : done ? '✓' : '—'}</b><span>${esc(context)}</span>${s.finishedAt && mv.kind === 'weight' && done && typeof value === 'string' ? `<button class="history-edit-weight" data-edit-weight="${esc(mv.id)}" data-set-index="${setIndex}" aria-label="Corregir peso, serie ${setIndex + 1} de ${esc(mv.name)}">Corregir</button>` : ''}</div>`;
    }).join('');
    return `<div class="session-movement"><div class="session-movement-heading"><h4>${esc(mv.name)}</h4>${s.routineSnapshot ? `<button class="text-action" data-movement-progress="${esc(mv.id)}" aria-label="Ver progreso de ${esc(mv.name)}">Progreso</button>` : ''}</div><p>${esc(mv.reps || '')}${mv.timer ? ` · ${mv.timer} s` : ''}</p>${mv.note ? `<p class="session-note">${esc(mv.note)}</p>` : ''}<div class="session-sets">${sets}</div></div>`;
  }).join('')}</section>`).join('');

  openSheet(`
    <span class="eyebrow">Tu historial</span>
    <h2>${esc(day?.title || 'Entrenamiento anterior')}</h2>
    <p>${fmtDate(s.startedAt)} · ${fmtDuration(sessionDuration(s))}</p>
    ${s.entries?._autoFinish?.closedAt ? `<p class="training-caption">Cierre automático tras ${fmtDuration(s.entries._autoFinish.limitMinutes * 60000)}${s.entries._autoFinish.reviewedAt ? ' · Revisado' : ' · Pendiente de revisión'}</p>${!s.entries._autoFinish.reviewedAt ? '<button class="btn btn-ghost" id="auto-finish-confirm">Dejar así</button>' : ''}` : ''}
    ${isSoloCardio(s) ? '<button class="btn btn-primary" id="edit-duration">Editar duración</button>' : `
    <div class="session-actions"><button class="btn btn-primary history-edit-session" id="edit-session">${ED_ICON.edit} Editar sesión</button><button class="btn btn-ghost duration-edit" id="edit-duration">Editar duración</button>
    <button class="btn btn-ghost" id="session-day-report">Balance del día</button></div>
    ${!s.routineSnapshot ? '<p class="session-legacy">Esta sesión no conserva una copia original de su rutina. Los datos disponibles pueden no reflejar el plan de ese día.</p>' : ''}
    <div class="summary-grid">
      <div><b>${day ? p.done : Object.values(s.entries || {}).filter(Array.isArray).flat().filter(recordedSet).length}</b><span>Series</span></div>
      <div><b>${day ? `${p.pct}%` : '—'}</b><span>Completado</span></div>
      <div><b>${esc(day?.label?.replace('Día ', 'D') || '—')}</b><span>Rutina</span></div>
    </div>
    ${s.notes ? `<div class="block-note" style="margin-bottom:16px">${esc(s.notes)}</div>` : ''}
    ${personalRecordsHtml(s)}
    <div style="margin-bottom:18px">${rows}</div>`}
    <button class="btn btn-ghost" id="sheet-close">Cerrar</button>
    <button class="session-delete" id="sheet-delete">Eliminar sesión</button>
  `);

  $('#sheet-close').onclick = closeSheet;
  if ($('#edit-session')) $('#edit-session').onclick = () => openHistorySessionEditor(id);
  if ($('#auto-finish-confirm')) $('#auto-finish-confirm').onclick = () => acceptAutoFinish(id);
  $('#edit-duration').onclick = () => openDurationEditor(s, () => showSessionDetail(id));
  if ($('#session-day-report')) $('#session-day-report').onclick = () => trainingUI.openProgress('day', s.startedAt);
  bindRecordLinks();
  $$('[data-movement-progress]').forEach(button => {
    button.onclick = () => openMovementHistory(button.dataset.movementProgress, id);
  });
  $$('[data-edit-weight]').forEach(button => {
    button.onclick = () => {
      const movement = blocks.flatMap(block => block.movements).find(item => item.id === button.dataset.editWeight);
      const scroll = $('#sheet').scrollTop;
      const index = Number(button.dataset.setIndex);
      openHistoryWeightEditor(id, movement, index, () => {
        showSessionDetail(id);
        $('#sheet').scrollTop = scroll;
        $$('[data-edit-weight]').find(item => item.dataset.editWeight === movement.id && Number(item.dataset.setIndex) === index)?.focus({ preventScroll: true });
      });
    };
  });
  $('#sheet-delete').onclick = async () => {
    const confirmed = await confirmSheet({ title: 'Eliminar sesión', body: 'Se eliminará este entrenamiento. El cambio también se enviará a tus dispositivos al sincronizar.', confirm: 'Eliminar', cancel: 'Conservar', danger: true });
    if (!confirmed) return;
    let deleted;
    try {
      deleted = await db.deleteSession(id, s);
    } catch (error) {
      showSessionDetail(id);
      toast(error.name === 'SessionConflictError' ? error.message : 'No se pudo eliminar la sesión. Vuelve a intentarlo.');
      return;
    }
    state.sessions = state.sessions.filter(x => x.id !== id);
    closeSheet();
    renderHistory();
    renderHome();
    const undo = async () => {
      let restored;
      try {
        restored = await db.updateSession(deleted, current => {
          delete current.deletedAt;
          return current;
        }, { restoreDeleted: true });
      } catch (error) {
        if (error.name === 'SessionConflictError') toast(error.message);
        else toast('No se pudo restaurar la sesión.', { label: 'Reintentar', fn: undo });
        return;
      }
      state.sessions = [...state.sessions.filter(item => item.id !== id), restored];
      renderHistory(); renderHome();
      sync.syncQuietly();
    };
    toast('Sesión eliminada', { label: 'Deshacer', fn: undo });
    sync.syncQuietly();
  };
}

let homeNoticeId = '', homeNoticePaused = false, homeNoticeTimer = null;

function renderHomeNotices(advance = false) {
  const region = $('#home-notices');
  const slots = $$('.home-notice-track > div').filter(slot => slot.firstElementChild);
  const current = Math.max(0, slots.findIndex(slot => slot.id === homeNoticeId));
  const index = advance && slots.length ? (current + 1) % slots.length : current;
  const active = slots[index];
  homeNoticeId = active?.id || '';
  region.hidden = !active;
  for (const slot of $$('.home-notice-track > div')) {
    slot.getAnimations().forEach(animation => animation.cancel());
    slot.hidden = slot !== active;
  }
  $('#home-notice-controls').hidden = slots.length < 2;
  $('#notice-next').setAttribute('aria-label', `Siguiente aviso, ${index + 1} de ${slots.length}`);
  $('#notice-next').onclick = () => renderHomeNotices(true);
  const pause = $('#notice-pause');
  pause.setAttribute('aria-pressed', String(homeNoticePaused));
  pause.setAttribute('aria-label', homeNoticePaused ? 'Reanudar avisos automáticos' : 'Pausar avisos automáticos');
  pause.title = pause.getAttribute('aria-label');
  pause.onclick = () => { homeNoticePaused = !homeNoticePaused; renderHomeNotices(); };
  if (advance && active && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    active.animate([{ opacity: 0.4, transform: 'translateY(3px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 220, easing: 'ease-out' });
  }
  if (slots.length < 2) { clearInterval(homeNoticeTimer); homeNoticeTimer = null; }
  else if (!homeNoticeTimer) homeNoticeTimer = setInterval(() => {
    if (state.view === 'home' && !document.hidden && !homeNoticePaused &&
        !matchMedia('(prefers-reduced-motion: reduce)').matches && !region.matches(':hover') &&
        !region.contains(document.activeElement) && !$('#sheet-backdrop').classList.contains('show')) renderHomeNotices(true);
  }, 8000);
}

/** Aviso de cambio de rutina: aparece 14 días antes de la fecha del plan. */
function renderRoutineAlert() {
  const slot = $('#routine-alert');
  const legacy = $('#legacy-routine-notice');
  legacy.innerHTML = '';
  if (state.legacyFallback) {
    legacy.innerHTML = '<p class="notice warn" role="status">Plan histórico de compatibilidad, no confirmado: no hay una copia guardada de la rutina original. Revisa o importa tu plan desde Mis rutinas; el historial se conserva.</p>';
    slot.innerHTML = '';
    renderHomeNotices();
    return;
  }
  if (!state.profile.routineChangeDate) { slot.innerHTML = ''; renderHomeNotices(); return; }
  const target = new Date(state.profile.routineChangeDate + 'T12:00:00').getTime();
  const days = Math.ceil((target - Date.now()) / 86400000);

  if (days > 14) { slot.innerHTML = ''; renderHomeNotices(); return; }

  const vencida = days <= 0;
  slot.innerHTML = `
    <button class="home-notice-action${vencida ? ' due' : ''}" id="btn-routine-alert" aria-label="${vencida ? 'Actualizar rutina' : `Cambio de rutina en ${days} ${days === 1 ? 'día' : 'días'}`} · ${esc(fmtDate(target, { day: 'numeric', month: 'long' }))}" title="${esc(fmtDate(target, { day: 'numeric', month: 'long' }))}">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M8 3v4M16 3v4M3 10h18"/></svg>
      <strong>${vencida ? 'Actualizar rutina' : `Rutina · en ${days} ${days === 1 ? 'día' : 'días'}`}</strong>
    </button>`;
  $('#btn-routine-alert').onclick = openImportRoutine;
  renderHomeNotices();
}

/* ---------- Notas del entrenamiento ---------- */

function updateNotesButton() {
  $('#btn-workout-menu').classList.toggle('has-note', Boolean(state.session?.notes?.trim()));
}

function openWorkoutMenu() {
  openSheet(`<span class="eyebrow">Tu entrenamiento</span><h2>A mano, sin estorbar</h2><div class="list-card">
    <button class="list-row" id="workout-notes"><span class="lr-body"><strong>Nota del entrenamiento</strong><small>${state.session?.notes ? 'Tienes una nota guardada' : 'Sensaciones o detalles que quieras recordar'}</small></span><span aria-hidden="true">›</span></button>
    <button class="list-row" id="workout-rest"><span class="lr-body"><strong>Iniciar descanso</strong><small>${state.restSeconds} segundos</small></span><span aria-hidden="true">›</span></button>
    <button class="list-row" id="workout-preferences"><span class="lr-body"><strong>Preferencias de entrenamiento</strong><small>Sin cambiar las series del coach</small></span><span aria-hidden="true">›</span></button>
    <button class="list-row" id="workout-balance"><span class="lr-body"><strong>Balance de la semana</strong><small>Sesiones finalizadas y registros comparables</small></span><span aria-hidden="true">›</span></button></div>`);
  $('#workout-notes').onclick = openNotes;
  $('#workout-rest').onclick = () => { closeSheet(); startRest(state.restSeconds); };
  $('#workout-preferences').onclick = openTrainingPreferences;
  $('#workout-balance').onclick = () => trainingUI.openProgress('week', Date.now());
}

function openNotes() {
  const current = state.session?.notes || '';
  openSheet(`
    <div class="grabber"></div>
    <h2>Nota del entrenamiento</h2>
    <p>Cómo te sentiste, molestias, qué máquina estaba ocupada… lo que te sirva al revisarlo después.</p>
    <textarea class="paste-area" id="note-area" style="min-height:110px" placeholder="Hoy dormí poco y bajé el peso en sentadilla…">${esc(current)}</textarea>
    <button class="btn btn-primary" id="note-save">Guardar</button>
    <button class="btn btn-ghost" id="note-cancel">Cancelar</button>
  `);
  $('#note-cancel').onclick = closeSheet;
  $('#note-save').onclick = async () => {
    state.session.notes = $('#note-area').value.trim();
    await saveSession(true);
    updateNotesButton();
    closeSheet();
    toast(state.session.notes ? 'Nota guardada' : 'Nota vacía');
  };
}

/* ---------- Historial de un ejercicio ---------- */

function recordedExerciseCatalog() {
  const exercises = new Map();
  for (const session of state.sessions.filter(item => item.finishedAt && !item.deletedAt && item.startedAt <= Date.now()).sort((first, second) => second.startedAt - first.startedAt)) {
    for (const movement of session.routineSnapshot?.blocks.flatMap(block => block.movements) || []) {
      if (!session.entries?.[movement.id]?.some(recordedSet)) continue;
      const key = exerciseRatingKey(movement);
      if (!exercises.has(key)) exercises.set(key, { key, movement: { ...movement, name: canonicalExerciseName(movement.name) }, sessionId: session.id, sessions: new Set(), aliases: new Set() });
      const item = exercises.get(key);
      item.sessions.add(session.id);
      if (normalizeExercise(movement.name) !== normalizeExercise(item.movement.name)) item.aliases.add(movement.name);
    }
  }
  return [...exercises.values()];
}

function openExerciseProgress() {
  const exercises = recordedExerciseCatalog();
  openSheet(`<span class="eyebrow">Tu historial</span><h2>Progreso por ejercicio</h2><p class="training-caption">Tus registros, sin rankings ni unidades inventadas.</p><label class="progress-search"><span>Buscar ejercicio</span><input id="progress-search" type="search" placeholder="Nombre del ejercicio" autocomplete="off"></label><div class="exercise-progress-list" id="exercise-progress-list"></div>`);
  const render = () => {
    const query = normalizeExercise($('#progress-search').value);
    const rows = exercises.filter(item => matchesExerciseName(item.movement.name, query));
    $('#exercise-progress-list').innerHTML = rows.length ? rows.map(item => {
      const context = [item.movement.equipment, item.movement.note, ...item.aliases].filter(Boolean).join(' · ');
      return `<button class="exercise-progress-item" data-progress-movement="${esc(item.movement.id)}" data-source-session="${esc(item.sessionId)}"><span><strong>${esc(item.movement.name)}</strong>${context ? `<small>${esc(context)}</small>` : ''}<small>${plural(item.sessions.size, 'sesión registrada', 'sesiones registradas')}</small></span><span aria-hidden="true">›</span></button>`;
    }).join('') : `<p class="movement-history-empty">${query ? 'No hay ejercicios con ese nombre.' : 'Tus ejercicios aparecerán aquí al completar un entrenamiento. Los registros sin copia de la rutina siguen disponibles por fecha.'}</p>`;
    $$('[data-progress-movement]').forEach(button => {
      button.onclick = () => openMovementHistory(button.dataset.progressMovement, button.dataset.sourceSession);
    });
  };
  $('#progress-search').oninput = render;
  render();
}

function loadGroupLabel(group, index) {
  return [group.record.label === 'Habitual' ? 'Tu equipo' : group.record.label,
    group.record.variant === 'alternative' ? 'Alternativo' : null, `${group.record.reps} reps`,
    `Plan ${group.prescription}`, group.note, index == null ? null : `Grupo ${index + 1} · ${fmtDate(group.points.at(-1).at, { day: 'numeric', month: 'short' })}`].filter(Boolean).join(' · ');
}

function loadTrendHtml(group) {
  const { points, record } = group;
  const first = points[0], last = points.at(-1);
  const min = Math.min(...points.map(point => point.load)), max = Math.max(...points.map(point => point.load));
  const coordinates = points.map(point => ({
    x: points.length === 1 ? 160 : 24 + (point.at - first.at) / Math.max(1, last.at - first.at) * 272,
    y: max === min ? 76 : 128 - (point.load - min) / (max - min) * 104
  }));
  const line = coordinates.map(point => `${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(' ');
  const percentage = first.load > 0 && points.length > 1 ? (last.load - first.load) / first.load * 100 : null;
  const change = Number.isFinite(percentage) ? percentage : null;
  return `<div class="load-trend-card">
    <div class="load-trend-heading"><span class="eyebrow">Carga registrada · ${record.reps} reps</span><span>${plural(points.length, 'sesión', 'sesiones')}</span></div>
    <div class="load-trend-value"><strong><span data-trend-load>${last.load}</span></strong><span data-trend-change>${change === null ? points.length === 1 ? 'Primera referencia' : first.load === 0 ? 'Referencia inicial en cero' : 'No se puede calcular el porcentaje' : `${change > 0 ? '+' : ''}${Math.round(change)}% desde el primer registro comparable`}</span></div>
    <svg class="load-trend-chart" viewBox="0 0 320 152" role="img" aria-label="${esc(`Carga máxima por sesión con ${record.reps} reps. Primer registro: ${first.load}; último: ${last.load}; mejor: ${max}.`)}">
      <path class="load-trend-grid" d="M24 24H296M24 76H296M24 128H296"/>
      <polyline class="load-trend-line" pathLength="1" points="${line}"/>
      <line class="load-trend-cursor" x1="${coordinates.at(-1).x}" x2="${coordinates.at(-1).x}" y1="16" y2="136"/>
      ${coordinates.map((point, index) => `<circle data-trend-point="${index}" class="${index === coordinates.length - 1 ? 'latest selected' : ''}" cx="${point.x}" cy="${point.y}" r="${index === coordinates.length - 1 ? 5 : 3}"/>`).join('')}
    </svg>
    <div class="load-trend-dates"><span>${fmtDate(first.at, { day: 'numeric', month: 'short', year: 'numeric' })}</span>${points.length > 1 ? `<span>${fmtDate(last.at, { day: 'numeric', month: 'short', year: 'numeric' })}</span>` : ''}</div>
    <input class="load-trend-scrubber" type="range" min="0" max="${points.length - 1}" step="1" value="${points.length - 1}" aria-label="Registro de carga" ${points.length < 2 ? 'disabled' : ''}>
    <div class="load-trend-selection"><time data-trend-date>${fmtDate(last.at, { day: 'numeric', month: 'short', year: 'numeric' })}</time><button type="button" class="text-action" data-trend-open>Ver sesión</button></div>
    <div class="load-trend-best"><span>Mejor registro comparable</span><b>${max} × ${record.reps}</b></div>
  </div><details class="load-trend-context"><summary>Sobre estos datos</summary><p>Máximo de cada sesión con el mismo equipo y reps registradas. No es un 1RM ni un nivel de fuerza. Los cambios de equipo no registrados no se pueden distinguir; las reps del plan no demuestran esfuerzo.</p></details>`;
}

function bindLoadTrend(container, group, onSelect = null) {
  if (!container || !group) return;
  const slider = container.querySelector('.load-trend-scrubber');
  const chart = container.querySelector('.load-trend-chart');
  const markers = [...chart.querySelectorAll('[data-trend-point]')];
  let selected = group.points.length - 1, activePointer = null;
  const select = index => {
    selected = Math.max(0, Math.min(group.points.length - 1, index));
    const point = group.points[selected], marker = markers[selected];
    const date = fmtDate(point.at, { day: 'numeric', month: 'short', year: 'numeric' });
    container.querySelector('[data-trend-load]').textContent = point.load;
    container.querySelector('[data-trend-date]').textContent = date;
    const first = group.points[0];
    const change = first.load > 0 ? Math.round((point.load - first.load) / first.load * 100) : null;
    container.querySelector('[data-trend-change]').textContent = !selected ? 'Primera referencia' : change === null ? 'Referencia inicial en cero' : `${change > 0 ? '+' : ''}${change}% desde el primer registro comparable`;
    slider.value = selected;
    slider.setAttribute('aria-valuetext', `${point.load} · ${group.record.reps} reps · ${date}`);
    for (const cursor of chart.querySelectorAll('.load-trend-cursor')) {
      cursor.setAttribute('x1', marker.getAttribute('cx'));
      cursor.setAttribute('x2', marker.getAttribute('cx'));
    }
    markers.forEach((item, position) => {
      item.classList.toggle('selected', position === selected);
      item.setAttribute('r', position === selected ? '6' : '3');
    });
    onSelect?.(point, group.record);
  };
  const selectFromPointer = event => {
    const screen = chart.createSVGPoint();
    screen.x = event.clientX; screen.y = event.clientY;
    const local = screen.matrixTransform(chart.getScreenCTM().inverse());
    const nearest = markers.reduce((best, marker, index) => Math.abs(Number(marker.getAttribute('cx')) - local.x) <
      Math.abs(Number(markers[best].getAttribute('cx')) - local.x) ? index : best, 0);
    select(nearest);
  };
  slider.oninput = () => select(Number(slider.value));
  chart.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return;
    activePointer = event.pointerId;
    chart.setPointerCapture(event.pointerId);
    selectFromPointer(event);
  };
  chart.onpointermove = event => { if (event.pointerId === activePointer) selectFromPointer(event); };
  chart.onpointerup = chart.onpointercancel = () => { activePointer = null; };
  container.querySelector('[data-trend-open]').onclick = () => showSessionDetail(group.points[selected].sessionId);
  select(selected);
}

function openMovementHistory(movementId, sourceSessionId = null) {
  const activeDay = sessionDay(sourceSessionId ? state.sessions.find(item => item.id === sourceSessionId) : state.session);
  const activeBlock = activeDay?.blocks.find(item => item.movements.some(movement => movement.id === movementId));
  const found = activeBlock ? { movement: activeBlock.movements.find(item => item.id === movementId), block: activeBlock } : findMovement(movementId);
  if (!found) return;
  const { movement } = found;
  const rows = movementHistoryRows(movement, state.sessions, Date.now(), sessionDay);
  const groups = movementLoadHistory(movement, state.sessions);
  openSheet(`<span class="eyebrow">Historial del ejercicio</span><h2>${esc(movement.name)}</h2>
    <p class="movement-history-count">${plural(rows.length, 'sesión', 'sesiones')}</p>
    ${groups.length === 1 ? `<p class="training-caption">${esc(loadGroupLabel(groups[0]))}</p>` : ''}
    ${groups.length > 1 ? `<div class="progress-contexts" role="group" aria-label="Registros comparables">${groups.map((group, index) => `<button data-trend-group="${index}" aria-pressed="${index === 0}">${esc(loadGroupLabel(group, index))}</button>`).join('')}</div>` : ''}
    <div id="movement-load-trend">${groups.length ? loadTrendHtml(groups[0]) : movement.kind === 'weight' && rows.length ? '<p class="training-caption">Tus pesos siguen abajo. La curva necesita registros con reps y contexto comparables; no adivinamos los datos antiguos ni comparamos asistencia o planes especiales.</p>' : ''}</div>
    <div class="movement-history">${rows.length ? rows.map(row => `<section class="movement-history-row">
      <header><h3>${fmtDate(row.session.startedAt, { day: 'numeric', month: 'short', year: 'numeric' })}</h3><button class="text-action" data-history-session="${esc(row.session.id)}">Ver sesión</button><span>${esc(row.movement.reps)} · ${plural(row.sets.length, 'serie', 'series')}</span></header>
      <div class="movement-history-sets">${row.sets.map(item => `<div class="movement-history-set"><span class="history-set-number">${item.index + 1}</span><strong>${row.movement.kind === 'weight' ? esc(item.value) : 'Hecha'}</strong><span>${item.record?.reps != null ? `${esc(item.record.reps)} reps` : esc(row.movement.reps)}</span>${item.record?.label && item.record.variant !== 'original' ? `<small class="history-set-equipment">${esc(item.record.label)}</small>` : ''}</div>`).join('')}</div>
    </section>`).join('') : '<p class="movement-history-empty">Aún no has registrado este ejercicio.</p>'}</div>`);
  $$('[data-trend-group]').forEach(button => {
    button.onclick = () => {
      $$('[data-trend-group]').forEach(item => item.setAttribute('aria-pressed', String(item === button)));
      $('#movement-load-trend').innerHTML = loadTrendHtml(groups[Number(button.dataset.trendGroup)]);
      bindLoadTrend($('#movement-load-trend'), groups[Number(button.dataset.trendGroup)]);
    };
  });
  bindLoadTrend($('#movement-load-trend'), groups[0]);
  $$('[data-history-session]').forEach(button => {
    button.onclick = () => showSessionDetail(button.dataset.historySession);
  });
}

/* ---------- Rutina: carga, importación y editor ---------- */

const ROUTINE_ID = 'active';

function routineRecord(record) {
  return {
    ...record,
    days: sanitizeRoutine(record.days),
    active: record.active == null && record.id === ROUTINE_ID ? true : Boolean(record.active),
    archived: Boolean(record.archived)
  };
}

function routineStats(days) {
  const clean = Array.isArray(days) ? days : [];
  return {
    days: clean.length,
    movements: clean.reduce((total, day) => total + day.blocks.reduce((count, block) => count + block.movements.length, 0), 0),
    sets: clean.reduce((total, day) => total + totalSets(day), 0)
  };
}

function activeRoutineRecord() {
  return state.routines.find(record => record.id === state.routineId) || null;
}

function pendingSessionSnapshots(sessions, days) {
  return sessions.filter(session => !session.deletedAt && !session.routineSnapshot && days.some(day => day.id === session.dayId))
    .map(session => ({ ...session, routineSnapshot: structuredClone(days.find(day => day.id === session.dayId)) }));
}

function verifyRoutineRevision(record, expected) {
  if ((record ? JSON.stringify(record) : null) !== expected) {
    throw new Error('Esta rutina cambió en otra ventana. No se sobrescribió nada; vuelve a abrir la biblioteca o el editor.');
  }
}

async function loadRoutine() {
  const raw = (await db.allRoutines()) || [];
  state.personalProfile = await db.getMeta('personalProfile');
  if (state.personalProfile != null) validatePersonalProfile(state.personalProfile);
  state.routineRevisions = new Map(raw.map(record => [record.id, JSON.stringify(record)]));
  const records = raw.filter(record => record && typeof record.id === 'string' && !record.deletedAt).map(routineRecord);
  const candidates = records.filter(record => record.active && !record.archived).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  state.routineConflict = candidates.length > 1;
  const legacyRecord = raw.find(record => record.id === ROUTINE_ID && record.active == null && !record.archived && !record.deletedAt);
  let active = state.routineConflict ? null : candidates[0] || (legacyRecord ? routineRecord(legacyRecord) : null);

  const legacyInstall = !raw.length && state.sessions.some(session => {
    if (session.routineSnapshot) return false;
    const day = DEFAULT_ROUTINE.find(item => item.id === session.dayId);
    const keys = Object.keys(session.entries || {}).filter(key => !key.startsWith('_'));
    const ids = new Set(day?.blocks.flatMap(block => block.movements.map(movement => movement.id)) || []);
    return keys.length > 0 && keys.every(key => ids.has(key));
  });
  state.legacyFallback = legacyInstall;
  if (!active && legacyInstall) {
    active = routineRecord({ id: ROUTINE_ID, name: 'Mi rutina', days: structuredClone(DEFAULT_ROUTINE), active: true, source: 'legacy' });
    records.push(active);
  }

  state.routines = records;
  state.activeRoutineId = active?.id || null;
  state.routineId = active?.id || null;
  state.routineUpdatedAt = active?.updatedAt || null;
  state.routine = active?.days?.length ? active.days : [];
  const legacyProfile = active?.id === ROUTINE_ID || active?.source === 'legacy';
  const fallbackProfile = state.personalProfile || (legacyProfile ? PROFILE : EMPTY_PROFILE);
  state.profile = normalizeProfile(active?.profile || {}, fallbackProfile);
  if (state.routine.length) state.profile.daysPerWeek = Math.min(7, state.routine.length);

  await rebuildExerciseLibrary();
}

async function saveRoutine(days, name, newCycle = false) {
  const clean = sanitizeRoutine(days);
  if (!clean.length) throw new Error('La rutina quedó vacía');
  const targetId = state.draftRoutineId || state.routineId || ROUTINE_ID;
  const expectedActiveId = state.activeRoutineId;
  const expectedStoredActiveId = state.routineRevisions.has(expectedActiveId) ? expectedActiveId : null;
  const draft = Boolean(state.draft);
  const draftActivate = state.draftActivate;
  const draftSource = state.draftSource;
  const draftGeneration = draft ? structuredClone(state.draftGeneration) : null;
  const expectedRevision = state.draftBaseline?.id === targetId ? state.draftBaseline.revision : state.routineRevisions.get(targetId) || null;
  const result = await db.updateRoutineLibrary(({ routines: records, sessions, exercises, personalProfile }) => {
    const existing = records.find(record => record.id === targetId);
    verifyRoutineRevision(existing, expectedRevision);
    if (backupActiveRoutines(records, []).length > 1) throw new Error('Elige primero una sola rutina activa desde Mis rutinas.');
    const oldActive = backupActiveRoutines(records, [])[0];
    const inheritedProfile = oldActive?.profile || (personalProfile ? validatePersonalProfile(personalProfile) : state.profile);
    if ((oldActive?.id || null) !== expectedStoredActiveId) {
      throw new Error('La rutina activa cambio en otra ventana. Abre de nuevo el editor.');
    }
    const keepCurrentActive = existing?.active && targetId === expectedActiveId;
    const activate = keepCurrentActive || (draft ? draftActivate !== false : true);
    if (activate && (state.session || sessions.some(session => !session.finishedAt && !session.deletedAt)) && targetId !== expectedActiveId) {
      throw new Error('Termina la sesión antes de activar otra rutina. Puedes guardarla sin activarla.');
    }
    const previousDays = oldActive?.days || state.routine;
    const previousCycle = existing?.days?.[0] || (targetId === state.routineId ? state.routine[0] : clean[0]);
    const oldCycle = previousDays[0]?.cycleId || 'legacy';
    const cycle = newCycle
      ? { cycleId: uid(), cycleName: `Rutina · ${fmtDate(Date.now(), { day: 'numeric', month: 'short', year: 'numeric' })}`, cycleStartedAt: Date.now() }
      : { cycleId: previousCycle?.cycleId, cycleName: previousCycle?.cycleName, cycleStartedAt: previousCycle?.cycleStartedAt };
    clean.forEach(day => Object.assign(day, cycle));
    const changes = [];
    if (newCycle && activate && oldActive?.days?.length) {
      changes.push({
        id: `cycle-${oldCycle === 'legacy' ? uid() : oldCycle}`,
        name: oldActive.name || previousDays[0]?.cycleName || 'Historial sin ciclo',
        days: structuredClone(oldActive.days), active: false, archived: true, source: 'cycle'
      });
    }
    if (activate) {
      for (const record of backupActiveRoutines(records, []).filter(record => record.id !== targetId)) {
        changes.push({ ...record, active: false });
      }
    }
    const now = Date.now();
    const routineSource = existing?.source === 'legacy' ? 'manual' : existing?.source || draftSource || 'manual';
    changes.push({
      ...(existing || {}),
      id: targetId,
      name: String(name || 'Mi rutina').trim().slice(0, 100) || 'Mi rutina',
      days: clean,
      active: activate,
      archived: false,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      lastUsedAt: activate ? now : existing?.lastUsedAt,
      source: routineSource,
      ...(draftGeneration ? { generation: draftGeneration } : {}),
      userModifiedAt: now,
      ...(existing?.profile ? { profile: existing.profile } : activate && inheritedProfile?.name ? { profile: inheritedProfile } : {})
    });
    const exerciseSource = draftSource === 'import' || ['import', 'imported', 'legacy'].includes(routineSource) ? 'imported' : 'private';
    return {
      routines: changes,
      sessions: pendingSessionSnapshots(sessions, previousDays),
      exercises: routineExerciseChanges(clean, targetId, exerciseSource, exercises, Boolean(draftGeneration) || exerciseSource === 'imported'),
      result: newCycle && activate && oldActive?.days?.length ? oldCycle : null
    };
  });
  try {
    await loadAll({ preserveSession: true });
    await loadRoutine();
  } catch {
    throw new Error('La rutina se guardo, pero no se pudo actualizar la pantalla. Vuelve a abrir la app antes de crear otro ciclo.');
  }
  return result;
}

function exerciseNameKey(name) {
  return String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function routineExerciseChanges(days, routineId, origin, existing, preserveExisting = false) {
  const current = new Map(existing.map(record => [record.id, record]));
  const changes = new Map();
  const recordKey = record => exerciseNameKey(canonicalExerciseName(record.name));
  const catalogByName = new Map(EXERCISE_CATALOG.map(record => [recordKey(record), record]));
  const personalSource = origin === 'imported' ? 'imported' : origin === 'restored' ? 'restored' : 'private';
  const now = Date.now();
  for (const movement of days.flatMap(day => day.blocks.flatMap(block => block.movements))) {
    const name = canonicalExerciseName(String(movement.name || '').trim());
    const nameKey = exerciseNameKey(name);
    if (!name || !nameKey) continue;
    const candidates = [...current.values()].filter(record => !record.deletedAt &&
      recordKey(record) === nameKey &&
      (!record.equipment || !movement.equipment || equipmentAliases(record)[0] === equipmentAliases(movement)[0]) &&
      ['kind', 'note'].every(key => !record[key] || !movement[key] || exerciseNameKey(record[key]) === exerciseNameKey(movement[key])));
    const contexts = new Set(candidates.map(record => exerciseRatingKey(record)));
    const linked = candidates.filter(record => ['importedRoutineIds', 'createdRoutineIds', 'restoredRoutineIds'].some(key => record[key]?.includes(routineId)));
    const previous = linked.length === 1 ? linked[0] : contexts.size === 1 ? candidates[0] : null;
    if (!previous && candidates.length || !previous && preserveExisting && [...current.values()].some(record => record.deletedAt && recordKey(record) === nameKey)) continue;
    if (previous && preserveExisting) {
      const sourceKey = personalSource === 'imported' ? 'importedRoutineIds' : personalSource === 'restored' ? 'restoredRoutineIds' : 'createdRoutineIds';
      if (previous.deletedAt || previous[sourceKey]?.includes(routineId)) continue;
      const record = { ...previous, [sourceKey]: [...new Set([...(previous[sourceKey] || []), routineId])],
        sources: [...new Set([...(previous.sources || (previous.source ? [previous.source] : [])), personalSource])], updatedAt: now };
      changes.set(record.id, record);
      current.set(record.id, record);
      continue;
    }
    const catalogMatch = catalogByName.get(nameKey);
    const sources = new Set(previous?.sources || (previous?.source ? [previous.source] : []));
    sources.add(personalSource);
    const record = {
      ...(previous || {}),
      id: previous?.id || `exercise-${uid()}`,
      name: previous?.name || name,
      nameKey,
      muscleGroup: previous?.muscleGroup || movement.muscleGroup || catalogMatch?.muscleGroup || exerciseFocus(movement),
      kind: previous?.kind || movement.kind || catalogMatch?.kind || 'weight',
      timer: previous?.timer ?? movement.timer,
      equipment: previous?.equipment || movement.equipment || catalogMatch?.equipment || '',
      ...(previous?.note || movement.note ? { note: previous?.note || movement.note } : {}),
      source: sources.has('private') ? 'private' : sources.has('imported') ? 'imported' : 'restored',
      sources: [...sources],
      importedRoutineIds: personalSource === 'imported' ? [...new Set([...(previous?.importedRoutineIds || []), routineId])] : previous?.importedRoutineIds || [],
      createdRoutineIds: personalSource === 'private' ? [...new Set([...(previous?.createdRoutineIds || []), routineId])] : previous?.createdRoutineIds || [],
      ...(personalSource === 'restored' ? { restoredRoutineIds: [...new Set([...(previous?.restoredRoutineIds || []), routineId])] } : {}),
      importedAt: previous?.importedAt || now,
      createdAt: previous?.createdAt || now,
      updatedAt: now
    };
    changes.set(record.id, record);
    current.set(record.id, record);
  }
  return [...changes.values()];
}

async function rebuildExerciseLibrary() {
  await db.updateRoutineLibrary(({ routines, exercises }) => {
    const current = new Map(exercises.map(record => [record.id, record]));
    const changes = [];
    for (const routine of routines.filter(record => !record.deletedAt)) {
      const origin = ['import', 'imported', 'legacy'].includes(routine.source) ? 'imported' :
        ['manual', 'private', 'generated', 'duplicate', 'cycle'].includes(routine.source) ? 'private' : 'restored';
      for (const exercise of routineExerciseChanges(sanitizeRoutine(routine.days), routine.id, origin, [...current.values()], true)) {
        current.set(exercise.id, exercise);
        changes.push(exercise);
      }
    }
    return { exercises: changes };
  });
  state.exercises = (await db.allExercises()).filter(record => !record.deletedAt);
}

async function activateRoutine(id) {
  if (state.session) return toast('Termina o descarta la sesión antes de cambiar de rutina');
  let committed = false;
  try {
    const target = await db.updateRoutineLibrary(({ routines, sessions, personalProfile }) => {
      if (sessions.some(session => !session.finishedAt && !session.deletedAt)) {
        throw new Error('Termina o descarta la sesion antes de cambiar de rutina.');
      }
      const selected = routines.find(record => record.id === id && !record.archived && !record.deletedAt);
      if (!selected) throw new Error('La rutina ya no esta disponible. Abre de nuevo la biblioteca.');
      const activePlans = backupActiveRoutines(routines, []);
      const days = activePlans.length === 1 ? activePlans[0].days : activePlans.length ? [] : state.routine;
      const inheritedProfile = (activePlans.length === 1 ? activePlans[0].profile : null) ||
        (personalProfile ? validatePersonalProfile(personalProfile) : null);
      return {
        routines: [...activePlans.filter(record => record.id !== id).map(record => ({ ...record, active: false })),
          { ...selected, active: true, lastUsedAt: Date.now(),
            ...(!selected.profile && inheritedProfile?.name ? { profile: { ...inheritedProfile } } : {}) }],
        sessions: pendingSessionSnapshots(sessions, days),
        result: selected
      };
    });
    committed = true;
    await loadAll();
    await loadRoutine();
    closeSheet();
    renderHome(); await renderSettings();
    sync.syncQuietly();
    toast(`${target.name || 'Rutina'} · ahora está activa`);
  } catch (error) {
    toast(committed ? 'La rutina se activo, pero no se pudo actualizar la pantalla. Vuelve a abrir la app.' :
      `No se cambio la rutina. ${error?.message || 'Intentalo de nuevo.'}`);
  }
}

async function duplicateRoutine(id) {
  const source = state.routines.find(record => record.id === id);
  if (!source) return;
  await db.putRoutine({
    ...source,
    id: `routine-${uid()}`,
    name: `${source.name || 'Rutina'} · copia`,
    days: structuredClone(source.days),
    active: false,
    archived: false,
    source: 'duplicate',
    createdAt: Date.now(),
    updatedAt: undefined
  });
  await loadRoutine();
  openRoutineCatalog();
  scheduleAccountBackup();
  toast('Rutina duplicada');
}

async function archiveRoutine(id) {
  const target = state.routines.find(record => record.id === id);
  if (!target || target.active) return toast('La rutina activa no se puede archivar');
  const revision = state.routineRevisions.get(id) || null;
  const ok = await confirmSheet({ title: 'Archivar rutina', body: `“${target.name || 'Rutina'}” seguirá guardada, pero dejará de aparecer entre tus rutinas disponibles.`, confirm: 'Archivar', cancel: 'Conservar' });
  if (!ok) return;
  await changeRoutineArchive(id, true, revision);
}

async function changeRoutineArchive(id, archived, revision = state.routineRevisions.get(id) || null) {
  let committed = false;
  try {
    await db.updateRoutineLibrary(({ routines }) => {
      const current = routines.find(record => record.id === id);
      verifyRoutineRevision(current, revision);
      if (!current || (archived && current.active)) throw new Error('La rutina ya no está disponible para esta acción.');
      return { routines: [{ ...current, archived, ...(archived ? { active: false } : {}) }] };
    });
    committed = true;
    await loadRoutine();
    openRoutineCatalog();
    scheduleAccountBackup();
    toast(archived ? 'Rutina archivada' : 'Rutina restaurada');
  } catch (error) {
    console.error('No se pudo actualizar el archivo de rutinas.', error);
    toast(committed ? 'El cambio se guardó, pero no se pudo actualizar la pantalla. Vuelve a abrir la app.' : error.message);
  }
}

function routineCard(record, archived = false) {
  const stats = routineStats(record.days);
  const label = record.active ? 'Activa' : archived ? 'Archivada' : 'Guardada';
  return `<article class="routine-card${record.active ? ' active' : ''}${archived ? ' archived' : ''}">
    <button class="routine-choice" data-routine-open="${esc(record.id)}" aria-pressed="${record.active}">
      <span class="routine-card-mark" aria-hidden="true">${record.active ? '✓' : '·'}</span>
      <span class="routine-card-copy"><strong>${esc(record.name || 'Rutina sin nombre')}</strong><small>${stats.days} ${stats.days === 1 ? 'día' : 'días'} · ${stats.movements} ${stats.movements === 1 ? 'ejercicio' : 'ejercicios'} · ${stats.sets} series</small></span>
      <span class="routine-card-state">${label}</span>
    </button>
    <div class="routine-card-actions">
      ${archived ? `<button class="routine-card-action" data-routine-restore="${esc(record.id)}" aria-label="Restaurar ${esc(record.name || 'rutina')}" title="Restaurar">${ED_ICON.restore}</button>` : `<button class="routine-card-action" data-routine-edit="${esc(record.id)}" aria-label="Editar ${esc(record.name || 'rutina')}" title="Editar">${ED_ICON.edit}</button><button class="routine-card-action" data-routine-duplicate="${esc(record.id)}" aria-label="Duplicar ${esc(record.name || 'rutina')}" title="Duplicar">${ED_ICON.duplicate}</button>${record.active ? '' : `<button class="routine-card-action danger" data-routine-archive="${esc(record.id)}" aria-label="Archivar ${esc(record.name || 'rutina')}" title="Archivar">${ED_ICON.trash}</button>`}`}
    </div>
  </article>`;
}

async function openRoutineCatalog(initialTab = 'plans') {
  const token = sheetToken;
  try {
    await loadRoutine();
  } catch (error) {
    console.error('No se pudo leer la biblioteca de rutinas.', error);
    toast('No se pudo leer la biblioteca. Tus planes se conservan; vuelve a intentar.');
    return;
  }
  if (token !== sheetToken) return;
  const available = state.routines.filter(record => !record.archived);
  const archived = state.routines.filter(record => record.archived);
  openSheet(`<div class="routine-catalog">
    <h2>Biblioteca</h2>
    <div class="library-tabs catalog-tabs" role="group" aria-label="Biblioteca"><button data-library="plans">Rutinas</button><button data-library="lists">Mis listas</button><button data-library="explore">Explorar</button></div>
    <section id="library-explore" hidden>
      ${[false, true].map(football => `<h3 class="eyebrow">${football ? 'Fútbol' : 'General'}</h3>${guidedPlans.map((plan, index) => Boolean(plan.football) !== football ? '' : `
        <details name="guided-plan"><summary><span><strong>${plan.title}</strong><small>${plan.moves.length} ejercicios · ${plan.equipment}</small></span></summary>
          <p>${plan.purpose}</p>
          ${plan.moves.map(([name, , reps, note]) => `<div class="guided-move"><details><summary><span>${name}</span><b>${/^\d+$/.test(reps) ? `${reps} reps` : reps.replace('repeticiones', 'reps')}</b></summary><small>${note}</small></details>${exerciseSearchLink(name)}</div>`).join('')}
          <small>${plan.category === 'power' ? 'Calienta antes. Detente si hay dolor o pierdes el control al caer.' : 'No fuerces el movimiento. Detente si hay dolor.'}</small>
          <div class="guided-actions"><button class="btn btn-ghost" data-guided-edit="${index}">Editar copia</button><button class="btn btn-primary" data-guided-start="${index}" ${state.session ? 'disabled' : ''}>Solo hoy</button></div>
          ${state.session ? '<p>Ya tienes una sesión en curso.</p>' : ''}
        </details>`).join('')}`).join('')}
    </section>
    <section id="library-plans">
    ${state.routineConflict ? '<p class="notice warn" role="alert">Hay varias rutinas marcadas como activas. Elige una para resolverlo; las otras y tu historial se conservarán.</p>' : ''}
    <div class="routine-catalog-list">${available.map(record => routineCard(record)).join('')}</div>
    ${archived.length ? `<details class="routine-archive"><summary>Archivadas · ${archived.length}</summary>${archived.map(record => routineCard(record, true)).join('')}</details>` : ''}
    <div class="routine-catalog-actions"><button id="btn-catalog-import"><img src="icons/clipboard-check.svg" alt="">Importar del gym</button><button id="btn-catalog-generate"><img src="icons/battery-charging.svg" alt="">Generar rutina</button><button id="btn-catalog-new"><span aria-hidden="true">+</span>Crear desde cero</button></div>
    </section>
    <section class="repertoire" id="library-lists" hidden>
      <div class="library-total"><strong>${new Set(state.repertoires.flatMap(list => list.days[0].blocks.map(block => normalizeExercise(block.movements[0].name)))).size}</strong> ejercicios únicos</div>
      ${state.repertoires.map((list, index) => {
        const blocks = list.days[0].blocks;
        const breakdown = Object.entries({ strength: 'fuerza', mobility: 'movilidad', power: 'potencia', cardio: 'cardio' }).map(([category, label]) => {
          const count = blocks.filter(block => block.category === category).length;
          return count ? `${count} ${label}` : '';
        }).filter(Boolean).join(' · ');
        const strength = blocks.filter(block => block.category === 'strength').length;
        return `<details><summary><b style="--strength:${100 * strength / blocks.length}%">${blocks.length}</b><span><strong>${esc(list.name)}</strong><small>${breakdown}</small></span></summary>
        <button class="text-action list-rename" data-rename="${index}">Cambiar nombre</button>
        <form class="list-editor" hidden><input aria-label="Nombre de la lista" required maxlength="100" value="${esc(list.name)}"><button type="submit">Guardar</button><button type="button">Cancelar</button><small role="alert"></small></form>
        <div class="field-grid"><button class="text-action" data-list-rate="${index}">Calificar</button><button class="text-action" data-list-use="${index}">Crear rutina</button></div>
        ${list.days[0].blocks.map(block => {
          const [movement] = block.movements;
          const group = { mobility: 'Movilidad', power: 'Potencia' }[block.category] || MUSCLE_GROUPS[movement.muscleGroup];
          return `<div class="repertoire-item"><strong>${esc(movement.name)}</strong><small>${esc([group, movement.equipment].filter(Boolean).join(' · '))}</small></div>`;
        }).join('')}</details>`;
      }).join('')}
      <div class="library-tools"><button id="list-sync">Sincronizar listas</button><button id="list-import">${state.repertoires.length ? 'Reemplazar archivo' : 'Importar archivo'}</button></div>
      <input id="list-file" type="file" accept=".json,application/json" hidden><p role="alert" class="correction-error" id="list-error"></p>
    </section>
  </div>`);
  $('#sheet .sheet-toolbar').prepend($('.routine-catalog h2'));
  const selectTab = tab => {
    $$('[data-library]').forEach(button => {
      const active = button.dataset.library === tab;
      button.setAttribute('aria-pressed', String(active));
      $(`#library-${button.dataset.library}`).hidden = !active;
    });
  };
  $$('[data-library]').forEach(button => button.onclick = () => selectTab(button.dataset.library));
  for (const button of $$('#library-explore .guided-actions button')) button.onclick = () => {
    const editing = button.hasAttribute('data-guided-edit');
    const plan = guidedPlans[button.dataset.guidedEdit ?? button.dataset.guidedStart];
    const id = uid();
    const day = { id, label: editing ? 'Día 1' : 'Solo hoy', title: plan.title, subtitle: '', blocks: guidedBlocks(plan, id) };
    if (editing) return openEditor([day], [], { name: plan.title, source: 'manual', activate: false });
    if (state.session || state.startingSession) return;
    closeSheet();
    startOrOpen(id, { ...day, quickDay: true });
  };
  selectTab(!state.routineConflict && ['lists', 'explore'].includes(initialTab) ? initialTab : 'plans');
  showEditorDrafts();
  $('#btn-catalog-import').onclick = openImportRoutine;
  $('#btn-catalog-new').onclick = openBlankRoutine;
  $('#btn-catalog-generate').onclick = () => openRoutineGenerator();
  $$('[data-list-use]').forEach(button => button.onclick = () => openRoutineGenerator({ routineIds: [state.repertoires[button.dataset.listUse].id] }));
  $$('[data-list-rate]').forEach(button => button.onclick = () => openExerciseRatings(state.repertoires[button.dataset.listRate].id, () => openRoutineCatalog('lists')));
  const fileInput = $('#list-file');
  const listError = $('#list-error');
  const syncButton = $('#list-sync');
  syncButton.onclick = async () => {
    if (syncButton.disabled) return;
    const restore = freezeControls([...$('#library-lists').querySelectorAll('button,input')]);
    syncButton.textContent = 'Sincronizando…';
    listError.textContent = '';
    try {
      state.repertoires = await sync.syncRepertoire();
      if (fileInput.isConnected) await openRoutineCatalog('lists');
      toast(state.repertoires.length ? 'Listas sincronizadas' : 'No hay listas guardadas en tu cuenta.');
    } catch (error) { listError.textContent = error.message; }
    finally { restore(); syncButton.textContent = 'Sincronizar listas'; }
  };
  $$('[data-rename]').forEach(button => {
    const list = state.repertoires[button.dataset.rename];
    const form = button.nextElementSibling;
    const input = form.querySelector('input');
    const message = form.querySelector('small');
    const finish = () => {
      form.hidden = true;
      button.hidden = false;
      button.focus({ preventScroll: true });
    };
    button.onclick = () => {
      button.hidden = true;
      form.hidden = false;
      message.textContent = '';
      input.value = list.name;
      input.select();
      input.focus();
    };
    form.querySelector('[type=button]').onclick = finish;
    form.onkeydown = event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(); }
    };
    form.onsubmit = async event => {
      event.preventDefault();
      if (input.disabled) return;
      const name = input.value.trim();
      if (!name) { message.textContent = 'Escribe un nombre.'; return; }
      if (name === list.name) return finish();
      const restore = freezeControls([...$('#library-lists').querySelectorAll('button,input')]);
      try {
        const data = await db.getMeta('repertoireLists');
        const record = data?.lists.find(item => `repertoire-${item.id}` === list.id);
        if (!record || record.name.trim() !== list.name) throw new Error('La lista cambió. Vuelve a abrir la biblioteca.');
        record.name = name;
        const renameOnly = Boolean(data.owner && data.revision && (!data.dirty || data.renameOnly));
        await db.setMeta('repertoireLists', { ...data, dirty: true, renameOnly });
        list.name = name;
        button.closest('details').querySelector('summary strong').textContent = name;
        finish();
        if (renameOnly && sync.status().signedIn && navigator.onLine) {
          try {
            const updated = await sync.syncRepertoire({ automatic: true });
            toast(updated ? 'Nombre sincronizado' : 'Nombre guardado en este dispositivo');
          } catch (error) { toast(`Nombre guardado aquí · ${error.message}`); }
        } else toast('Nombre guardado en este dispositivo');
      } catch (error) { message.textContent = error.message; }
      finally { restore(); }
    };
  });
  $('#list-import').onclick = () => fileInput.click();
  fileInput.onchange = async () => {
    const [file] = fileInput.files;
    if (!file) return;
    fileInput.value = '';
    try {
      if (file.size > 1000000) throw new Error('El archivo supera 1 MB.');
      const data = JSON.parse(await file.text());
      const lists = repertoireLists(data);
      if (!fileInput.isConnected || (state.repertoires.length && !confirm('¿Reemplazar las listas y su respaldo al sincronizar? Tus rutinas y calificaciones se conservan.'))) return;
      const current = await db.getMeta('repertoireLists');
      await db.setMeta('repertoireLists', { version: 1, lists: data.lists, owner: current?.owner, revision: current?.revision, dirty: true });
      state.repertoires = lists;
      scheduleAccountBackup();
      if (fileInput.isConnected) await openRoutineCatalog('lists');
    } catch (error) {
      listError.textContent = error instanceof SyntaxError ? 'Selecciona un archivo JSON de repertorio válido.' : error.message;
    }
  };
  $$('[data-routine-open]').forEach(button => { button.onclick = () => activateRoutine(button.dataset.routineOpen); });
  $$('[data-routine-edit]').forEach(button => { button.onclick = () => {
    const record = state.routines.find(item => item.id === button.dataset.routineEdit);
    if (record) openEditor(record.days, [], { routineId: record.id, name: record.name, activate: record.active, source: record.source || 'manual' });
  }; });
  $$('[data-routine-duplicate]').forEach(button => { button.onclick = () => duplicateRoutine(button.dataset.routineDuplicate); });
  $$('[data-routine-archive]').forEach(button => { button.onclick = () => archiveRoutine(button.dataset.routineArchive); });
  $$('[data-routine-restore]').forEach(button => { button.onclick = () => changeRoutineArchive(button.dataset.routineRestore, false); });
}

function exerciseKindLabel(kind) {
  return kind === 'check' ? 'Marca o tiempo' : 'Registro de peso';
}

function exerciseGroupKey(record) {
  return record.muscleGroup && MUSCLE_GROUPS[record.muscleGroup] ? record.muscleGroup : exerciseFocus(record);
}

function matchesLibraryExercise(record, query) {
  return matchesExerciseName(record.name, query) ||
    ('pliometria'.includes(query) && jumpsByName.has(movementNameKey(record.name)));
}

function exerciseGroupLabel(record) {
  const group = exerciseGroupKey(record);
  if (record.category === 'power') return `Pliometría · ${MUSCLE_GROUPS[group]}`;
  return record.muscleGroup && MUSCLE_GROUPS[record.muscleGroup] ? MUSCLE_GROUPS[group] : group === 'none' ? 'Enfoque automático' : `Automático · ${MUSCLE_GROUPS[group]}`;
}

function exerciseSourceSet(record) {
  return new Set(Array.isArray(record.sources) && record.sources.length ? record.sources : [record.source].filter(Boolean));
}

function allExerciseRecords() {
  return [
    ...EXERCISE_CATALOG.map(record => ({ ...record, name: canonicalExerciseName(record.name), source: 'catalog', sources: ['catalog'] })),
    ...personalExerciseViews()
  ];
}

function personalExerciseViews() {
  const groups = new Map();
  const ignored = new Set(['id', 'createdAt', 'updatedAt', 'importedAt', 'importedRoutineIds', 'createdRoutineIds', 'restoredRoutineIds']);
  for (const record of state.exercises) {
    const signature = JSON.stringify(Object.fromEntries(Object.entries(record).filter(([key]) => !ignored.has(key)).sort(([a], [b]) => a.localeCompare(b))));
    const previous = groups.get(signature);
    if (!previous) { groups.set(signature, { ...record, duplicateCount: 1 }); continue; }
    previous.duplicateCount++;
    for (const key of ['importedRoutineIds', 'createdRoutineIds', 'restoredRoutineIds']) {
      previous[key] = [...new Set([...(Array.isArray(previous[key]) ? previous[key] : []), ...(Array.isArray(record[key]) ? record[key] : [])])];
    }
  }
  return [...groups.values()];
}

function exerciseRecordPriority(record) {
  if (record.favorite) return -1;
  const sources = exerciseSourceSet(record);
  if (sources.has('imported')) return 0;
  if (sources.has('restored')) return 0;
  if (sources.has('private')) return 1;
  return 2;
}

function pickerExerciseRecords() {
  const unique = new Map();
  for (const record of allExerciseRecords().sort((first, second) => exerciseRecordPriority(first) - exerciseRecordPriority(second) || first.name.localeCompare(second.name, 'es'))) {
    const key = exerciseRatingKey(record);
    if (!unique.has(key)) unique.set(key, { ...record, name: canonicalExerciseName(record.name) });
  }
  return [...unique.values()];
}

function exerciseSourceLabel(record) {
  if (record.source === 'catalog') return 'Catálogo REAWAKEN';
  const sources = exerciseSourceSet(record);
  if (sources.has('imported') && sources.has('private')) return 'Tuyo · también importado';
  if (sources.has('imported') || record.source === 'import') return 'Importado de una rutina';
  if (sources.has('restored')) return 'Desde una rutina guardada';
  return 'Creado por ti';
}

function exerciseEquipmentValues() {
  return [...new Set([
    ...EXERCISE_CATALOG.map(record => record.equipment),
    ...state.exercises.map(record => record.equipment)
  ].filter(Boolean))].sort((first, second) => first.localeCompare(second, 'es'));
}

function exerciseRoutineRefs(record) {
  if (record.source === 'catalog') return [];
  const ids = new Set(['importedRoutineIds', 'createdRoutineIds', 'restoredRoutineIds'].flatMap(key => Array.isArray(record[key]) ? record[key] : []));
  return state.routines.filter(routine => !routine.deletedAt && routine.source !== 'cycle' && ids.has(routine.id));
}

function exerciseCard(record, lastUsed) {
  const action = record.source === 'catalog'
    ? `<button class="routine-card-action" data-exercise-copy="${esc(record.id)}" aria-label="Crear ficha personal de ${esc(record.name)}" title="Crear ficha personal">${ED_ICON.plus}</button>`
    : `<button class="routine-card-action" data-exercise-edit="${esc(record.id)}" aria-label="Editar ${esc(record.name)}" title="Editar">${ED_ICON.edit}</button>`;
  const details = [record.gym, record.zone, ...(Array.isArray(record.tags) ? record.tags : [])].filter(Boolean);
  const routines = exerciseRoutineRefs(record);
  return `<article class="exercise-card">
    <div class="exercise-card-copy"><strong>${record.favorite ? '<span class="exercise-favorite" aria-label="Favorito">★</span> ' : ''}${esc(record.name)}</strong><small>${esc(exerciseGroupLabel(record))} · ${esc(exerciseKindLabel(record.kind))}${record.equipment ? ` · ${esc(record.equipment)}` : ''}</small>${details.length ? `<small>${esc(details.join(' · '))}</small>` : ''}${lastUsed ? `<small>Último registro con este nombre: ${fmtDate(lastUsed, { day: 'numeric', month: 'short' })}</small>` : ''}<span class="exercise-card-source">${esc(exerciseSourceLabel(record))}</span>${routines.length ? `<small class="exercise-card-routines">${esc(routines.map(routine => routine.name || 'Rutina sin nombre').join(' · '))}</small>` : ''}${record.duplicateCount > 1 ? `<small>${record.duplicateCount} fichas idénticas agrupadas · sin borrar registros</small>` : ''}</div>
    ${action}
  </article>`;
}

function renderExerciseLibrary() {
  const query = exerciseNameKey($('#exercise-search')?.value || '');
  const source = $('#exercise-source')?.value || 'all';
  const routineId = $('#exercise-routine-filter')?.value || 'all';
  const group = $('#exercise-group-filter')?.value || 'all';
  const equipment = $('#exercise-equipment-filter')?.value || 'all';
  const organization = $('#exercise-organization')?.value || 'all';
  const dates = new Map();
  for (const session of state.sessions.filter(item => item.finishedAt && !item.deletedAt)) {
    for (const movement of session.routineSnapshot?.blocks.flatMap(block => block.movements) || []) {
      if (session.entries?.[movement.id]?.some(recordedSet)) {
        const key = exerciseRatingKey(movement);
        dates.set(key, Math.max(dates.get(key) || 0, session.startedAt));
      }
    }
  }
  const records = allExerciseRecords().filter(record => {
    const sources = exerciseSourceSet(record);
    const routines = exerciseRoutineRefs(record);
    const searchable = [record.name, record.gym, record.zone, ...(Array.isArray(record.tags) ? record.tags : [])].filter(Boolean).join(' ');
    return (!query || exerciseNameKey(searchable).includes(query) || matchesLibraryExercise(record, query)) &&
      (organization === 'all' || (organization === 'favorites' ? record.favorite : organization.startsWith('gym:') && record.gym === organization.slice(4))) &&
      (source === 'all' || (source === 'catalog' ? record.source === 'catalog' : sources.has(source) || (source === 'imported' && record.source === 'import'))) &&
      (routineId === 'all' || (routineId === 'shared' ? routines.length > 1 : routines.some(routine => routine.id === routineId))) &&
      (group === 'all' || exerciseGroupKey(record) === group) &&
      (equipment === 'all' || (equipment === 'none' ? !record.equipment : record.equipment === equipment));
  }).sort((first, second) => Number(Boolean(second.favorite)) - Number(Boolean(first.favorite)) || first.name.localeCompare(second.name, 'es'));
  $('#exercise-library-count').textContent = `${records.length} ${records.length === 1 ? 'ejercicio visible' : 'ejercicios visibles'}`;
  $('#exercise-library-list').innerHTML = records.length
    ? records.map(record => exerciseCard(record, dates.get(exerciseRatingKey(record)))).join('')
    : '<div class="exercise-library-empty"><span>⌕</span><strong>No hay coincidencias</strong><small>Prueba otro nombre, enfoque u origen.</small></div>';
  $$('[data-exercise-edit]').forEach(button => {
    button.onclick = () => openExerciseForm(state.exercises.find(item => item.id === button.dataset.exerciseEdit));
  });
  $$('[data-exercise-copy]').forEach(button => {
    button.onclick = () => openExerciseForm(null, EXERCISE_CATALOG.find(item => item.id === button.dataset.exerciseCopy));
  });
}

function openExercisePicker(blockIndex, movementIndex) {
  const movement = edDay()?.blocks[blockIndex]?.movements[movementIndex];
  if (!movement) return;
  openSheet(`<div class="exercise-picker">
    <div class="exercise-library-heading"><span class="eyebrow">REAWAKEN · Biblioteca</span><h2>Elegir ejercicio</h2><p>Tus importados aparecen primero; el catálogo base queda disponible debajo.</p></div>
    <label class="field"><span>Buscar</span><input id="exercise-picker-search" autocomplete="off" placeholder="Nombre del ejercicio"></label>
    <p class="exercise-library-count" id="exercise-picker-count"></p>
    <div class="exercise-picker-list" id="exercise-picker-list"></div>
    <button class="btn btn-ghost exercise-picker-manual" id="exercise-picker-manual" type="button">Escribir manualmente</button>
  </div>`);

  const render = () => {
    const query = exerciseNameKey($('#exercise-picker-search')?.value || '');
    const records = pickerExerciseRecords()
      .filter(record => !query || exerciseNameKey(record.name).includes(query) || matchesLibraryExercise(record, query));
    $('#exercise-picker-count').textContent = `${records.length} ${records.length === 1 ? 'coincidencia' : 'coincidencias'}`;
    $('#exercise-picker-list').innerHTML = records.length ? records.map(record => `<button class="exercise-picker-option" type="button" data-pick-exercise="${esc(record.id)}">
      <span><strong>${esc(record.name)}</strong><small>${esc(exerciseGroupLabel(record))} · ${esc(exerciseKindLabel(record.kind))}${record.equipment ? ` · ${esc(record.equipment)}` : ''}${record.note ? ` · ${esc(record.note)}` : ''}</small></span><span aria-hidden="true">›</span>
    </button>`).join('') : '<div class="exercise-library-empty"><span>⌕</span><strong>No hay coincidencias</strong><small>Prueba otro nombre.</small></div>';
    $$('#exercise-picker-list [data-pick-exercise]').forEach(button => {
      button.onclick = () => {
        const record = records.find(item => item.id === button.dataset.pickExercise);
        if (!record) return;
        const target = edDay()?.blocks[blockIndex]?.movements[movementIndex];
        if (!target) return closeSheet();
        const previous = jumpsByName.get(movementNameKey(target.name));
        if (previous && target.note === previous.cue) target.note = '';
        target.name = record.name;
        target.muscleGroup = record.muscleGroup || '';
        target.kind = record.kind === 'check' ? 'check' : 'weight';
        if (record.category === 'power') target.reps = record.reps;
        if (Number.isFinite(record.timer)) target.timer = record.timer;
        else delete target.timer;
        if (record.equipment) target.equipment = record.equipment;
        else delete target.equipment;
        edTouch();
        closeSheet();
        refreshEdDay();
        toast('Ejercicio seleccionado');
      };
    });
  };
  render();
  $('#exercise-picker-search').oninput = render;
  $('#exercise-picker-manual').onclick = closeSheet;
}

function openExerciseLibrary() {
  openSheet(`<div class="exercise-library">
    <div class="exercise-library-heading"><span class="eyebrow">Tu biblioteca de ejercicios</span><h2>Ejercicios</h2><p>Los ejercicios de tus rutinas guardadas se reúnen aquí para reutilizarlos. El catálogo es una fuente opcional.</p></div>
    <p class="training-caption" id="library-storage-note">Tus fichas, favoritos y etiquetas se guardan aquí y, con tu cuenta conectada, también en Supabase.</p>
    <div class="exercise-library-filters">
      <label class="field"><span>Buscar</span><input id="exercise-search" autocomplete="off" placeholder="Nombre del ejercicio"></label>
      <div class="field-grid">
        <label class="field"><span>Origen</span><select id="exercise-source"><option value="all">Todos</option><option value="catalog">Catálogo base</option><option value="imported">Importados</option><option value="restored">De rutinas guardadas</option><option value="private">Creados por ti</option></select></label>
        <label class="field"><span>Enfoque</span><select id="exercise-group-filter"><option value="all">Todos</option>${Object.entries(MUSCLE_GROUPS).map(([key, label]) => `<option value="${key}">${esc(label)}</option>`).join('')}</select></label>
      </div>
      <label class="field"><span>Rutina de origen</span><select id="exercise-routine-filter"><option value="all">Todas</option><option value="shared">Compartidos entre rutinas</option>${state.routines.filter(routine => !routine.deletedAt && routine.source !== 'cycle').map(routine => `<option value="${esc(routine.id)}">${esc(routine.name || 'Rutina sin nombre')}${routine.archived ? ' · Archivada' : ''}</option>`).join('')}</select></label>
      <label class="field"><span>Equipo</span><select id="exercise-equipment-filter"><option value="all">Todos</option><option value="none">Sin equipo indicado</option>${exerciseEquipmentValues().map(equipment => `<option value="${esc(equipment)}">${esc(equipment)}</option>`).join('')}</select></label>
      <label class="field"><span>Mi organización</span><select id="exercise-organization"><option value="all">Todos</option><option value="favorites">Favoritos</option>${[...new Set(state.exercises.map(record => record.gym).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es')).map(gym => `<option value="gym:${esc(gym)}">${esc(gym)}</option>`).join('')}</select></label>
    </div>
    <p class="exercise-library-count" id="exercise-library-count"></p>
    <div class="exercise-library-list" id="exercise-library-list"></div>
    <button class="btn btn-primary exercise-library-add" id="btn-exercise-new">${ED_ICON.plus} Nuevo ejercicio</button>
  </div>`);
  renderExerciseLibrary();
  $('#exercise-search').oninput = renderExerciseLibrary;
  $('#exercise-source').onchange = renderExerciseLibrary;
  $('#exercise-routine-filter').onchange = renderExerciseLibrary;
  $('#exercise-group-filter').onchange = renderExerciseLibrary;
  $('#exercise-equipment-filter').onchange = renderExerciseLibrary;
  $('#exercise-organization').onchange = renderExerciseLibrary;
  $('#btn-exercise-new').onclick = () => openExerciseForm();
}

async function openExerciseForm(existing = null, preset = null) {
  const token = sheetToken;
  if (existing) {
    try {
      existing = await db.getExercise(existing.id);
      if (!existing || existing.deletedAt) throw new Error('Esta ficha ya no está disponible.');
    } catch (error) {
      console.error('No se pudo abrir la ficha.', error);
      toast(error.message);
      return;
    }
    if (token !== sheetToken) return;
  }
  const base = existing || preset || {};
  const expected = existing ? JSON.stringify(existing) : null;
  const groupOptions = Object.entries(MUSCLE_GROUPS).map(([key, label]) => `<option value="${key}" ${base.muscleGroup === key ? 'selected' : ''}>${esc(label)}</option>`).join('');
  openSheet(`<div class="exercise-form">
    <span class="eyebrow">Biblioteca personal</span>
    <h2>${existing ? 'Editar ejercicio' : 'Nuevo ejercicio'}</h2>
    <p>Esta ficha es privada y no cambia ejercicios ni marcas anteriores. Para otra máquina usa un nombre que la distinga.</p>
    <form id="exercise-form">
      <div class="field"><label for="exercise-name">Nombre</label><input id="exercise-name" maxlength="100" autocomplete="off" required value="${esc(base.name || '')}" placeholder="Ej. Press de pecho · máquina A"></div>
      <div class="field-grid">
        <div class="field"><label for="exercise-group">Enfoque</label><select id="exercise-group"><option value="" ${!base.muscleGroup ? 'selected' : ''}>Automático</option>${groupOptions}</select></div>
        <div class="field"><label for="exercise-kind">Registro</label><select id="exercise-kind"><option value="weight" ${base.kind !== 'check' ? 'selected' : ''}>Peso</option><option value="check" ${base.kind === 'check' ? 'selected' : ''}>Marca / tiempo</option></select></div>
      </div>
      <div class="field"><label for="exercise-equipment">Equipo</label><input id="exercise-equipment" maxlength="60" autocomplete="off" value="${esc(base.equipment || '')}" placeholder="Ej. Mancuernas, polea o peso corporal"></div>
      <details class="exercise-organization-fields"><summary>Mi gym y etiquetas · opcional</summary><div class="field-grid">
        <div class="field"><label for="exercise-gym">Mi lugar o colección</label><input id="exercise-gym" maxlength="60" value="${esc(base.gym || '')}" placeholder="Ej. Mi gym"></div>
        <div class="field"><label for="exercise-zone">Zona o piso</label><input id="exercise-zone" maxlength="60" value="${esc(base.zone || '')}" placeholder="Ej. Planta baja"></div></div>
        <div class="field"><label for="exercise-tags">Etiquetas separadas por comas</label><input id="exercise-tags" maxlength="200" value="${esc(Array.isArray(base.tags) ? base.tags.join(', ') : base.tags || '')}" placeholder="Ej. pierna, movilidad"></div>
        <label class="preference-check"><input id="exercise-favorite" type="checkbox" ${base.favorite ? 'checked' : ''}><span>Favorito · mostrar primero</span></label></details>
      <p id="exercise-error" class="correction-error" role="alert"></p>
      <div class="sheet-form-actions"><button class="btn btn-primary" type="submit" id="exercise-save">${existing ? 'Guardar cambios' : 'Guardar ejercicio'}</button><button class="btn btn-ghost" type="button" id="exercise-cancel">Cancelar</button></div>
    </form>
  </div>`);
  $('#exercise-cancel').onclick = closeSheet;
  const form = $('#exercise-form');
  let saving = false;
  form.onsubmit = async event => {
    event.preventDefault();
    if (saving) return;
    const name = $('#exercise-name').value.trim();
    if (!name) return toast('Escribe un nombre para el ejercicio');
    const errorLabel = $('#exercise-error');
    const controls = [...form.querySelectorAll('button, input, select'), $('#sheet .sheet-dismiss')];
    let committed = false;
    let restoreControls;
    try {
      const now = Date.now();
      const record = {
        ...(existing || {}),
        id: existing?.id || `exercise-${uid()}`,
        name,
        muscleGroup: $('#exercise-group').value,
        kind: $('#exercise-kind').value,
        equipment: $('#exercise-equipment').value.trim(),
        gym: $('#exercise-gym').value.trim(),
        zone: $('#exercise-zone').value.trim(),
        tags: [...new Set($('#exercise-tags').value.split(',').map(tag => tag.trim()).filter(Boolean))],
        favorite: $('#exercise-favorite').checked,
        ...(preset ? { catalogId: preset.id } : {}),
        source: existing?.source || 'private',
        sources: existing?.sources || [existing?.source || 'private'],
        nameKey: exerciseNameKey(name),
        createdAt: existing?.createdAt || now,
        updatedAt: now
      };
      saving = sheetBusy = true;
      restoreControls = freezeControls(controls);
      await db.updateRoutineLibrary(({ exercises }) => {
        const current = exercises.find(item => item.id === record.id);
        if ((current ? JSON.stringify(current) : null) !== expected) throw new Error('Esta ficha cambió en otra ventana. Vuelve a abrirla antes de guardar.');
        if ((!existing || movementNameKey(existing.name) !== movementNameKey(record.name)) &&
          exercises.some(item => !item.deletedAt && item.id !== record.id && movementNameKey(item.name) === movementNameKey(record.name))) {
          throw new Error('Ese ejercicio ya está en tu biblioteca. Usa un nombre distinto para identificar otro equipo.');
        }
        return { exercises: [record] };
      });
      committed = true;
      state.exercises = (await db.allExercises()).filter(record => !record.deletedAt);
      scheduleAccountBackup();
      await renderSettings();
      sheetBusy = false;
      openExerciseLibrary();
      toast(existing ? 'Ejercicio actualizado' : 'Ejercicio guardado');
    } catch (error) {
      console.error('No se pudo guardar la ficha personal.', error);
      errorLabel.textContent = committed ? 'La ficha se guardó, pero no se pudo actualizar la pantalla. Vuelve a abrir la app.' : error.message || 'No se pudo guardar el ejercicio.';
    } finally {
      saving = sheetBusy = false;
      restoreControls?.();
    }
  };
}

function openImportRoutine() {
  openSheet(`
    <div class="grabber"></div>
    <h2>Importar rutina</h2>
    <button class="btn btn-primary" id="btn-routine-pdf"><img class="trophy-icon" src="icons/clipboard-check.svg" alt="" width="20" height="20">Cargar PDF</button>
    <input id="routine-pdf-file" type="file" accept="application/pdf,.pdf" hidden>
    <p id="routine-import-status" role="status">PDF con texto · Hasta 20 MB. Se revisa antes de guardar.</p>
    <label for="routine-paste">O pega el texto de tu rutina</label>
    <textarea class="paste-area" id="routine-paste" placeholder="Piso: DIA 1 Fuerza y potencia (tren inferior)&#10;1  Sentadilla en Smith  4  5 a 6&#10;2  Prensa + Goblet  3  8+12+15_7"></textarea>
    <button class="btn btn-ghost" id="btn-parse-routine">Interpretar texto</button>
    <button class="btn btn-ghost" id="btn-cancel-routine">Cancelar</button>
  `);
  const token = sheetToken;
  const controller = new AbortController();
  sheetDismiss = () => controller.abort();
  $('#btn-cancel-routine').onclick = closeSheet;
  const review = (extraWarnings = []) => {
    const { days, warnings } = parseRoutineText($('#routine-paste').value);
    if (!days.length) {
      $('#routine-import-status').textContent = 'No se reconocieron días de rutina. Revisa el texto; los encabezados deben indicar Día 1, Día 2…';
      return;
    }
    closeSheet();
    openEditor(days, [...extraWarnings, ...warnings], { name: 'Rutina importada', activate: true, source: 'import' });
    edTouch();  // lo interpretado todavía no existe en disco: salir sin guardar debe avisar
    toast(`${days.length} días interpretados · revísalos`);
  };
  $('#btn-parse-routine').onclick = () => review();
  $('#btn-routine-pdf').onclick = () => $('#routine-pdf-file').click();
  $('#routine-pdf-file').onchange = async event => {
    const file = event.target.files[0];
    if (!file) return;
    const button = $('#btn-routine-pdf'), parse = $('#btn-parse-routine'), paste = $('#routine-paste');
    button.disabled = parse.disabled = true;
    paste.readOnly = true;
    $('#routine-import-status').textContent = 'Leyendo PDF en este dispositivo…';
    try {
      const result = await extractRoutinePdf(file, { signal: controller.signal });
      if (token !== sheetToken) return;
      paste.value = result.text;
      review([...result.warnings, ...(result.emptyPages.length ? [`Páginas sin texto: ${result.emptyPages.join(', ')}. Revisa si falta parte del plan.`] : [])]);
    } catch (error) {
      if (token === sheetToken && error.name !== 'AbortError') $('#routine-import-status').textContent = error.message || 'No se pudo leer el PDF. Prueba pegar su texto.';
    } finally {
      if (token === sheetToken) {
        button.disabled = parse.disabled = false;
        paste.readOnly = false;
        event.target.value = '';
      }
    }
  };
}

const draftPrefix = 'reawaken:editor:';

function editorSnapshot() {
  return {
    days: state.draft, warnings: state.draftWarnings, day: state.edDay,
    revision: state.draftBaseline.revision, activeId: state.activeRoutineId,
    options: { routineId: state.draftRoutineId, name: state.draftRoutineName, activate: state.draftActivate,
      source: state.draftSource, generation: state.draftGeneration, newCycle: $('#ed-new-cycle').checked }
  };
}

function storeEditorDraft() {
  try {
    sessionStorage.setItem(state.edStorageKey, JSON.stringify(editorSnapshot()));
    $('#ed-draft-status').textContent = 'Borrador en esta pestaña';
  } catch { $('#ed-draft-status').textContent = 'Sin respaldo al recargar'; }
}

function clearEditorDraft() {
  try { sessionStorage.removeItem(state.edStorageKey); } catch {}
  state.edUndo = [];
  state.edPrevious = null;
}

function showEditorDrafts() {
  const plans = $('#library-plans');
  try {
    for (const key of Object.keys(sessionStorage).filter(item => item.startsWith(draftPrefix))) {
      const saved = JSON.parse(sessionStorage.getItem(key));
      if (!Array.isArray(saved?.days) || !saved.options?.routineId) continue;
      const button = document.createElement('button');
      button.className = 'text-action ed-resume';
      button.textContent = `Retomar borrador · ${saved.options.name || 'Nueva rutina'}`;
      button.onclick = () => {
        const changed = saved.revision !== (state.routineRevisions.get(saved.options.routineId) || null) || saved.activeId !== state.activeRoutineId;
        const options = changed ? { ...saved.options, routineId: null, name: `${saved.options.name} (copia)`, activate: false, newCycle: false } : saved.options;
        openEditor(saved.days, saved.warnings, { ...options, day: saved.day, storageKey: key });
        edTouch();
        if (changed) toast('La rutina cambió. Abrimos tu borrador como copia inactiva.');
      };
      plans.prepend(button);
    }
  } catch { toast('No se pudieron leer los borradores de esta pestaña.'); }
}

function openEditor(days, warnings = [], options = {}) {
  $('#ed-new-cycle').checked = options.newCycle === true;
  state.draftRoutineId = options.routineId || `routine-${uid()}`;
  state.draftBaseline = { id: state.draftRoutineId, revision: state.routineRevisions.get(state.draftRoutineId) || null };
  state.draftRoutineName = options.name || 'Nueva rutina';
  state.draftActivate = options.activate !== false;
  state.draftSource = options.source || 'manual';
  state.draftGeneration = options.generation || null;
  state.draft = JSON.parse(JSON.stringify(days));
  state.draftWarnings = warnings;
  state.edExpanded = new Set();
  state.edDay = options.day || 0;
  state.edStorageKey = options.storageKey || `${draftPrefix}${uid()}`;
  state.edUndo = [];
  state.edPrevious = structuredClone(editorSnapshot());
  state.edLastField = null;
  $('#ed-draft-status').textContent = '';
  $('#ed-undo').disabled = true;
  state.edDirty = false;
  renderEditor();
  setView('editor');
}

const ED_ICON = {
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z"/></svg>',
  duplicate: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4H4v12h4"/></svg>',
  restore: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 109-9 9 9 0 00-6.4 2.7L3 8"/><path d="M3 3v5h5"/></svg>',
  up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V6M6 12l6-6 6 6"/></svg>',
  down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v13M6 12l6 6 6-6"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 7V5h4v2M6.5 7l.9 12.1A1 1 0 008.4 20h7.2a1 1 0 001-.9L17.5 7"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  library: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>'
};

/** Día que se está editando ahora mismo. */
const edDay = () => state.draft[state.edDay];

function edTotals() {
  let movements = 0, sets = 0;
  for (const d of state.draft) {
    for (const b of d.blocks) {
      movements += b.movements.length;
      sets += b.movements.length * (b.sets || 0);
    }
  }
  return { movements, sets };
}

function edTouch(field = null) {
  const previous = state.edPrevious;
  const current = editorSnapshot();
  if (previous && (!field || field !== state.edLastField) && JSON.stringify(previous) !== JSON.stringify(current)) {
    state.edUndo.push(previous);
    if (state.edUndo.length > 25) state.edUndo.shift();
  }
  state.edLastField = field;
  state.edPrevious = structuredClone(current);
  $('#ed-undo').disabled = !state.edUndo.length;
  storeEditorDraft();
  state.edDirty = true;
  $('#ed-save').classList.remove('clean');
  // Un cambio nuevo invalida el "deshacer" pendiente.
  const t = $('#toast');
  if (t.classList.contains('has-action')) { t.classList.remove('show'); clearTimeout(t._t); }
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function renderEditor() {
  state.edDay = Math.min(Math.max(state.edDay || 0, 0), Math.max(state.draft.length - 1, 0));
  $('#ed-routine-name').value = state.draftRoutineName;
  $('#ed-activate-routine').checked = state.draftActivate;
  renderEdHeader();
  renderEdTabs();
  renderEdDay();
}

function renderEdHeader() {
  const t = edTotals();
  $('#ed-sub').textContent = `${plural(state.draft.length, 'día', 'días')} · ${plural(t.movements, 'ejercicio', 'ejercicios')} · ${plural(t.sets, 'serie', 'series')}`;
  $('#ed-save').classList.toggle('clean', !state.edDirty);
}

function renderEdTabs() {
  $('#ed-tabs').innerHTML = state.draft.map((d, i) => `
    <button class="ed-tab ${i === state.edDay ? 'on' : ''}" data-day-tab="${i}" role="tab" aria-selected="${i === state.edDay}">
      ${esc(d.label || `Día ${i + 1}`)}
    </button>`).join('') +
    `<button class="ed-tab ed-tab-add" data-add-day aria-label="Agregar día">${ED_ICON.plus}</button>`;
}

function openExerciseInfo(movement) {
  if (!movement) return;
  const group = exerciseFocus(movement);
  const secondary = exerciseGroups(movement).filter(key => key !== group);
  openSheet(`<div class="exercise-info">
    <div class="eyebrow">${movement.muscleGroup && movement.muscleGroup !== 'none' ? 'Enfoque asignado' : 'Enfoque orientativo'}</div>
    <h2>${esc(movement.name)}</h2>
    <div class="anatomy-stage">${muscleAtlas(exerciseGroups(movement))}</div>
    <h3>${MUSCLE_GROUPS[group]}</h3>
    ${secondary.length ? `<p>También: ${secondary.map(key => MUSCLE_GROUPS[key]).join(' · ')}</p>` : ''}
    <p>${group === 'none' ? 'No hay un grupo muscular asignado a este ejercicio.' : group === 'cardio' ? 'Trabajo cardiovascular; no se destaca un músculo aislado.' : 'Zona de énfasis, no un mapa de activación medido. La variante y la técnica pueden cambiar los músculos implicados.'}</p>
    <a class="btn btn-primary exercise-image-link" href="${esc(imageSearchUrl(movement.name))}" target="_blank" rel="noopener noreferrer">Google Imágenes <span aria-hidden="true">↗</span></a>
  </div>`);
}

function automaticGroupLabel(name) {
  return `Automático · ${MUSCLE_GROUPS[exerciseFocus({ name })]}`;
}

function edMovementHtml(bi, mi, m, count) {
  const p = `${bi}.${mi}`;
  const hasNote = !!(m.note && m.note.trim());
  return `
    <article class="ed-mv" data-mv="${p}" data-movement-id="${esc(m.id)}">
      <div class="ed-mv-top">
        <span class="ed-mvnum">${mi + 1}</span>
        <input class="ed-name" data-path="m.${p}.name" value="${esc(m.name)}" placeholder="Nombre del ejercicio" aria-label="Nombre del ejercicio ${mi + 1}" />
        <button class="ed-picker-trigger" data-pick-mv="${p}" type="button" aria-label="Elegir ejercicio ${mi + 1}" title="Elegir de la biblioteca">${ED_ICON.library}</button>
      </div>
      <div class="ed-mv-row">
        <label class="ed-field ed-field-reps"><span>Reps del plan</span>
          <input data-path="m.${p}.reps" value="${esc(m.reps)}" placeholder="10" />
        </label>
        <div class="ed-seg" data-kind="${p}">
          <button data-k="weight" aria-pressed="${m.kind === 'weight'}" class="${m.kind === 'weight' ? 'on' : ''}">Peso</button>
          <button data-k="check" aria-pressed="${m.kind === 'check' && !m.timer}" class="${m.kind === 'check' && !m.timer ? 'on' : ''}">Check</button>
          <button data-k="time" aria-pressed="${!!m.timer}" class="${m.timer ? 'on' : ''}">Tiempo</button>
        </div>
        <div class="ed-tools">
          <button class="ed-icon" data-move-mv="${p}" data-dir="-1" ${mi === 0 ? 'disabled' : ''} aria-label="Subir ejercicio">${ED_ICON.up}</button>
          <button class="ed-icon" data-move-mv="${p}" data-dir="1" ${mi === count - 1 ? 'disabled' : ''} aria-label="Bajar ejercicio">${ED_ICON.down}</button>
          <button class="ed-icon danger" data-del-mv="${p}" aria-label="Eliminar ejercicio">${ED_ICON.trash}</button>
        </div>
      </div>
      <label class="ed-field ed-timing" ${m.timer ? '' : 'hidden'}><span>Duración · segundos</span>
        <input data-path="m.${p}.timer" value="${m.timer || 20}" inputmode="numeric" aria-label="Duración del ejercicio en segundos" />
      </label>
      <input class="ed-note ${hasNote ? '' : 'ed-hide'}" data-path="m.${p}.note" value="${esc(m.note || '')}" placeholder="Nota para este ejercicio" />
      <label class="ed-field ed-muscle"><span>Grupo muscular</span><select data-path="m.${p}.muscleGroup" aria-label="Grupo muscular de ${esc(m.name)}"><option value="">${esc(automaticGroupLabel(m.name))}</option>${Object.entries(MUSCLE_GROUPS).map(([key, label]) => `<option value="${key}"${m.muscleGroup === key ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
      <button class="ed-note-add ${hasNote ? 'ed-hide' : ''}" data-note="${p}">+ Nota</button>
    </article>`;
}

function dayMuscleLabel(day) {
  const groups = dayFocus(day);
  if (day.blocks.some(block => block.movements.some(item => exerciseFocus(item) === 'cardio'))) groups.push('cardio');
  return groups.map(group => MUSCLE_GROUPS[group]).join(' · ');
}

function edBlockSummary(block) {
  const names = block.movements.map(item => item.name.trim() || 'Nuevo ejercicio');
  const plan = block.movements.map(item => item.timer ? `${item.timer} s` : item.reps || 'Libre');
  const type = names.length > 2 ? 'Circuito · ' : names.length === 2 ? 'Superserie · ' : '';
  const rest = block.rest == null ? '' : ` · ${block.rest} s de descanso`;
  return `<strong>${esc(names.join(' + ') || 'Bloque vacío')}</strong><small>${type}${block.sets} × ${esc(plan.join(' + '))}${rest}</small>`;
}

function renderEdDay() {
  const day = edDay();
  const body = $('#ed-body');

  const warn = state.draftWarnings?.length
    ? `<div class="notice warn ed-warn">
         <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 9v5M12 17.5v.5"/><circle cx="12" cy="12" r="9"/></svg>
         <div>${state.draftWarnings.map(w => esc(w)).join('<br>')}</div>
         <button class="ed-warn-x" data-drop-warn aria-label="Ocultar aviso">✕</button>
       </div>`
    : '';

  if (!day) {
    body.innerHTML = warn + `
      <div class="empty">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h16M4 18h10"/></svg>
        <p>Tu rutina quedó vacía.<br />Agrega un día para empezar.</p>
      </div>`;
    return;
  }

  const mvCount = day.blocks.reduce((a, b) => a + b.movements.length, 0);
  const setCount = day.blocks.reduce((a, b) => a + b.movements.length * (b.sets || 0), 0);

  const blocks = day.blocks.map((b, bi) => `
    <details class="ed-block" data-b="${bi}" ${state.edExpanded.has(b) || !b.movements.length || b.movements.some(item => !item.name.trim()) ? 'open' : ''}>
      <summary><span class="ed-index">${bi + 1}</span><span class="ed-overview">${edBlockSummary(b)}</span>${ED_ICON.down}</summary>
      <header class="ed-block-head">
        <span class="ed-bnum">Bloque ${bi + 1}</span>
        <span class="ed-bmeta">${plural(b.movements.length, 'ejercicio', 'ejercicios')} · ${plural(b.sets, 'serie', 'series')}</span>
        <div class="ed-tools">
          <button class="ed-icon" data-copy-block="${bi}" aria-label="Duplicar bloque" title="Duplicar bloque">${ED_ICON.duplicate}</button>
          <button class="ed-icon" data-move-block="${bi}" data-dir="-1" ${bi === 0 ? 'disabled' : ''} aria-label="Subir bloque">${ED_ICON.up}</button>
          <button class="ed-icon" data-move-block="${bi}" data-dir="1" ${bi === day.blocks.length - 1 ? 'disabled' : ''} aria-label="Bajar bloque">${ED_ICON.down}</button>
          <button class="ed-icon danger" data-del-block="${bi}" aria-label="Eliminar bloque">${ED_ICON.trash}</button>
        </div>
      </header>

      <div class="ed-fields3">
        <label class="ed-field"><span>Piso</span>
          <input data-path="b.${bi}.floor" value="${esc(b.floor || '')}" placeholder="—" />
        </label>
        <label class="ed-field num"><span>Series</span>
          <input data-path="b.${bi}.sets" value="${b.sets}" inputmode="numeric" placeholder="3" />
        </label>
        <label class="ed-field num"><span>Descanso</span>
          <input data-path="b.${bi}.rest" value="${b.rest ?? ''}" inputmode="numeric" placeholder="seg" />
        </label>
      </div>

      <div class="ed-mvs">${b.movements.map((m, mi) => edMovementHtml(bi, mi, m, b.movements.length)).join('')}</div>

      <button class="ed-add" data-add-mv="${bi}">${ED_ICON.plus} ${b.movements.length === 1 ? 'Crear superserie' : 'Añadir al bloque'}</button>
    </details>`).join('');

  body.innerHTML = warn + `
    <div class="ed-day" key="${state.edDay}">
      <div class="ed-card ed-day-card">
        <div class="ed-day-heading"><div class="ed-daychip">${esc(day.label || `Día ${state.edDay + 1}`)}</div>
          <button class="text-action" data-copy-day>${ED_ICON.duplicate} Duplicar día</button></div>
        <label class="ed-field lg"><span>Nombre del día</span>
          <input data-path="d.title" value="${esc(day.title)}" placeholder="Entrenamiento" />
        </label>
        <div class="ed-groups"><span>Grupos musculares</span>
          <output id="ed-groups">${esc(dayMuscleLabel(day) || 'Sin asignar')}</output>
        </div>
        ${day.subtitle ? `<label class="ed-field"><span>Descripción del día</span>
          <input data-path="d.subtitle" value="${esc(day.subtitle)}" />
        </label>` : ''}
        <div class="ed-daystats">
          <span><b>${day.blocks.length}</b> ${day.blocks.length === 1 ? 'bloque' : 'bloques'}</span>
          <span><b>${mvCount}</b> ${mvCount === 1 ? 'ejercicio' : 'ejercicios'}</span>
          <span><b>${setCount}</b> ${setCount === 1 ? 'serie' : 'series'}</span>
        </div>
      </div>

      ${blocks}

      <button class="ed-add ed-add-block" data-add-block>${ED_ICON.plus} Añadir ejercicio</button>
      <button class="ed-day-del" data-del-day>Eliminar este día</button>
    </div>`;
}

/** Vuelve a pintar el día conservando el scroll: evita el salto al agregar o borrar. */
function refreshEdDay() {
  const y = window.scrollY;
  renderEdHeader();
  renderEdDay();
  window.scrollTo({ top: y });
}

function edGoToDay(i) {
  state.edDay = i;
  state.edLastField = null;
  state.edPrevious.day = i;
  if (state.edDirty) storeEditorDraft();
  renderEdTabs();
  renderEdDay();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/** Borrado con deshacer: nada del editor se pierde de un solo toque. */
function edRemove(label, restore, remove) {
  remove();
  edTouch();
  refreshEdDay();
  toast(label, {
    label: 'Deshacer',
    fn: () => { restore(); edTouch(); refreshEdDay(); }
  });
}

const newMovement = () => ({ id: uid(), name: '', reps: '10', kind: 'weight' });

const newRoutineDay = number => ({
  id: uid(), label: `Día ${number}`, title: '', subtitle: '',
  accent: DAY_ACCENTS[(number - 1) % DAY_ACCENTS.length],
  blocks: [{ id: uid(), floor: null, sets: 3, movements: [newMovement()] }]
});

function openBlankRoutine() {
  openEditor([newRoutineDay(1)], [], { name: 'Nueva rutina', activate: true, source: 'manual' });
  edTouch();
  toast('Rutina nueva · agrega tu primer ejercicio');
}

function bindEditor() {
  const body = $('#ed-body');
  $('#ed-undo').innerHTML = ED_ICON.restore;
  $('#ed-undo').onclick = () => {
    const previous = state.edUndo.pop();
    if (!previous) return;
    const expanded = new Set([...state.edExpanded].map(block => block.id));
    state.draft = previous.days;
    state.edDay = previous.day;
    state.edExpanded = new Set(state.draft.flatMap(day => day.blocks).filter(block => expanded.has(block.id)));
    state.draftRoutineName = previous.options.name;
    state.draftActivate = previous.options.activate;
    $('#ed-new-cycle').checked = previous.options.newCycle;
    state.edPrevious = null;
    edTouch();
    renderEditor();
  };
  $('#ed-new-cycle').onchange = () => edTouch();
  body.addEventListener('toggle', event => {
    const element = event.target;
    if (!element.matches('.ed-block') || !element.isConnected) return;
    const block = edDay().blocks[Number(element.dataset.b)];
    if (element.open) state.edExpanded.add(block);
    else state.edExpanded.delete(block);
  }, true);

  const resolve = (path) => {
    const p = path.split('.');
    const day = edDay();
    if (p[0] === 'd') return { obj: day, key: p[1] };
    if (p[0] === 'b') return { obj: day.blocks[+p[1]], key: p[2] };
    return { obj: day.blocks[+p[1]].movements[+p[2]], key: p[3] };
  };

  body.addEventListener('input', (e) => {
    const path = e.target.dataset?.path;
    if (!path) return;
    const { obj, key } = resolve(path);

    if (key === 'sets') {
      const n = parseInt(e.target.value, 10);
      obj.sets = Number.isFinite(n) ? Math.min(12, Math.max(1, n)) : 1;
    } else if (key === 'rest' || key === 'timer') {
      const n = parseInt(e.target.value, 10);
      obj[key] = Number.isFinite(n) ? Math.min(7200, Math.max(key === 'timer' ? 1 : 0, n)) : undefined;
    } else if (key === 'floor') {
      obj.floor = e.target.value.trim() || null;
    } else {
      obj[key] = e.target.value;
      if (key === 'name') {
        const row = e.target.closest('.ed-mv');
        row.classList.remove('invalid');
        const select = row.querySelector('.ed-muscle select');
        select.options[0].textContent = automaticGroupLabel(obj.name);
        select.setAttribute('aria-label', `Grupo muscular de ${obj.name}`);
      }
    }
    const element = e.target.closest('.ed-block');
    if (['name', 'muscleGroup', 'sets'].includes(key)) {
      $('#ed-groups').textContent = dayMuscleLabel(edDay()) || 'Sin asignar';
    }
    if (element && ['sets', 'rest', 'name', 'reps', 'timer'].includes(key)) {
      element.querySelector('.ed-overview').innerHTML = edBlockSummary(edDay().blocks[Number(element.dataset.b)]);
    }
    edTouch(e.target);

    // Los contadores dependen de series y ejercicios: se refrescan sin repintar.
    if (key === 'sets') {
      const block = e.target.closest('.ed-block');
      const b = obj;
      block.querySelector('.ed-bmeta').textContent =
        `${plural(b.movements.length, 'ejercicio', 'ejercicios')} · ${plural(b.sets, 'serie', 'series')}`;
      renderEdHeader();
      updateEdDayStats();
    }
  });

  body.addEventListener('click', (e) => {
    const day = edDay();
    const hit = (attr) => e.target.closest(`[${attr}]`);
    let el;

    if ((el = hit('data-drop-warn'))) {
      state.draftWarnings = [];
      $('.ed-warn')?.remove();
      return;
    }
    if ((el = e.target.closest('.ed-seg button'))) {
      const p = el.parentElement.dataset.kind.split('.');
      const mv = day.blocks[+p[0]].movements[+p[1]];
      mv.kind = el.dataset.k === 'weight' ? 'weight' : 'check';
      if (el.dataset.k === 'time') mv.timer = mv.timer || 20;
      else delete mv.timer;
      el.parentElement.querySelectorAll('button').forEach(b => {
        b.classList.toggle('on', b === el);
        b.setAttribute('aria-pressed', String(b === el));
      });
      el.closest('.ed-mv').querySelector('.ed-timing').hidden = el.dataset.k !== 'time';
      el.closest('.ed-block').querySelector('.ed-overview').innerHTML = edBlockSummary(day.blocks[+p[0]]);
      edTouch(); haptic();
      return;
    }
    if ((el = hit('data-pick-mv'))) {
      const [blockIndex, movementIndex] = el.dataset.pickMv.split('.').map(Number);
      openExercisePicker(blockIndex, movementIndex);
      return;
    }
    if ((el = hit('data-note'))) {
      const input = el.closest('.ed-mv').querySelector('.ed-note');
      el.classList.add('ed-hide');
      input.classList.remove('ed-hide');
      input.focus();
      return;
    }
    if ((el = hit('data-move-mv'))) {
      const p = el.dataset.moveMv.split('.');
      const list = day.blocks[+p[0]].movements;
      const from = +p[1], to = from + Number(el.dataset.dir);
      if (to < 0 || to >= list.length) return;
      list.splice(to, 0, list.splice(from, 1)[0]);
      edTouch(); haptic(); refreshEdDay();
      return;
    }
    if (hit('data-copy-day')) {
      const copy = structuredClone(day);
      copy.id = uid();
      const number = Math.max(state.draft.length, ...state.draft.map(item => Number(item.label?.match(/\d+/)?.[0]) || 0)) + 1;
      copy.label = `Día ${number}`;
      copy.accent = DAY_ACCENTS[(number - 1) % DAY_ACCENTS.length];
      for (const block of copy.blocks) {
        block.id = uid();
        for (const movement of block.movements) movement.id = uid();
      }
      state.draft.push(copy);
      state.edDay = state.draft.length - 1;
      edTouch();
      renderEditor();
      $('#ed-tabs .on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      return;
    }
    if ((el = hit('data-copy-block'))) {
      const index = Number(el.dataset.copyBlock);
      const copy = JSON.parse(JSON.stringify(day.blocks[index]));
      copy.id = uid();
      copy.movements.forEach(movement => { movement.id = uid(); });
      day.blocks.splice(index + 1, 0, copy);
      state.edExpanded.add(copy);
      edTouch(); haptic(); refreshEdDay();
      toast('Bloque duplicado');
      return;
    }
    if ((el = hit('data-move-block'))) {
      const from = +el.dataset.moveBlock, to = from + Number(el.dataset.dir);
      if (to < 0 || to >= day.blocks.length) return;
      day.blocks.splice(to, 0, day.blocks.splice(from, 1)[0]);
      edTouch(); haptic(); refreshEdDay();
      return;
    }
    if ((el = hit('data-del-mv'))) {
      const p = el.dataset.delMv.split('.');
      const list = day.blocks[+p[0]].movements;
      const i = +p[1];
      const item = list[i];
      edRemove('Ejercicio eliminado', () => list.splice(i, 0, item), () => list.splice(i, 1));
      return;
    }
    if ((el = hit('data-del-block'))) {
      const i = +el.dataset.delBlock;
      const item = day.blocks[i];
      edRemove('Bloque eliminado', () => day.blocks.splice(i, 0, item), () => day.blocks.splice(i, 1));
      return;
    }
    if (hit('data-del-day')) {
      const i = state.edDay;
      const item = state.draft[i];
      state.draft.splice(i, 1);
      state.edDay = Math.max(0, Math.min(i, state.draft.length - 1));
      edTouch();
      renderEditor();
      window.scrollTo({ top: 0 });
      toast('Día eliminado', {
        label: 'Deshacer',
        fn: () => { state.draft.splice(i, 0, item); state.edDay = i; edTouch(); renderEditor(); }
      });
      return;
    }
    if ((el = hit('data-add-mv'))) {
      day.blocks[+el.dataset.addMv].movements.push(newMovement());
      edTouch(); haptic(); refreshEdDay();
      const mvs = $$(`.ed-block[data-b="${el.dataset.addMv}"] .ed-name`);
      mvs.at(-1)?.focus();
      return;
    }
    if (hit('data-add-block')) {
      day.blocks.push({ id: uid(), floor: null, sets: 3, movements: [newMovement()] });
      edTouch(); haptic(); refreshEdDay();
      $$('.ed-block').at(-1)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  });

  $('#ed-tabs').addEventListener('click', (e) => {
    const tab = e.target.closest('[data-day-tab]');
    if (tab) { haptic(); edGoToDay(+tab.dataset.dayTab); return; }
    if (e.target.closest('[data-add-day]')) {
      const n = Math.max(state.draft.length, ...state.draft.map(day => Number(day.label.match(/\d+/)?.[0]) || 0)) + 1;
      state.draft.push(newRoutineDay(n));
      state.edDay = state.draft.length - 1;
      edTouch(); haptic();
      renderEditor();
      window.scrollTo({ top: 0 });
      $('.ed-day-card input')?.focus();
    }
  });
}

function updateEdDayStats() {
  const day = edDay();
  if (!day) return;
  const stats = $('.ed-daystats');
  if (!stats) return;
  const mv = day.blocks.reduce((a, b) => a + b.movements.length, 0);
  const sets = day.blocks.reduce((a, b) => a + b.movements.length * (b.sets || 0), 0);
  stats.innerHTML = `<span><b>${day.blocks.length}</b> ${day.blocks.length === 1 ? 'bloque' : 'bloques'}</span>` +
    `<span><b>${mv}</b> ${mv === 1 ? 'ejercicio' : 'ejercicios'}</span>` +
    `<span><b>${sets}</b> ${sets === 1 ? 'serie' : 'series'}</span>`;
}

/** Marca los ejercicios sin nombre y salta al primero. Devuelve true si todo está bien. */
function edValidate() {
  const ids = new Set();
  for (const day of state.draft) {
    for (const item of [day, ...day.blocks, ...day.blocks.flatMap(block => block.movements)]) {
      if (ids.has(item.id)) { toast('Hay elementos repetidos en la rutina. Revisa la importación.'); return false; }
      ids.add(item.id);
    }
  }
  for (let di = 0; di < state.draft.length; di++) {
    for (const b of state.draft[di].blocks) {
      if (b.movements.some(m => !m.name.trim())) {
        if (state.edDay !== di) edGoToDay(di); else renderEdDay();
        $$('#ed-body .ed-mv').forEach(el => {
          const [bi, mi] = el.dataset.mv.split('.').map(Number);
          if (!state.draft[di].blocks[bi].movements[mi].name.trim()) el.classList.add('invalid');
        });
        $('#ed-body .ed-mv.invalid')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        toast('Ponle nombre a los ejercicios marcados');
        return false;
      }
    }
  }
  return true;
}

/* ---------- Stats / InBody ---------- */

/** Atributos que se muestran como barras, medidos contra tu propio histórico. */
const ATTRS = [
  { key: 'smm', label: 'Músculo · kg' },
  { key: 'pbf', label: 'Grasa corporal' },
  { key: 'tbw', label: 'Agua · L' },
  { key: 'protein', label: 'Proteína · kg' },
  { key: 'bmr', label: 'Metabolismo · kcal' }
];

function renderStrength() {
  const exercises = recordedExerciseCatalog().filter(item => item.movement.kind === 'weight').map(item => ({ ...item,
    groups: movementLoadHistory(item.movement, state.sessions) }));
  const muscles = Object.entries(MUSCLE_GROUPS).filter(([group]) => !['none', 'cardio', 'full'].includes(group));
  const coverage = trainingCoverage(state.routine, state.sessions);
  const byGroup = new Map(coverage.groups.map(item => [item.group, item]));
  let selectedRegion = state.strengthRegion || exerciseFocus(exercises.find(item => item.groups.length)?.movement || { name: '' });
  if (!muscles.some(([group]) => group === selectedRegion)) selectedRegion = 'chest';
  let mode = state.strengthMode || 'progress';
  const finished = state.sessions.filter(session => session.finishedAt && !session.deletedAt && session.startedAt <= Date.now()).sort((first, second) => second.startedAt - first.startedAt);
  const records = finished.slice(0, 5).flatMap(session => sessionPersonalRecords(session, state.sessions).map(record => ({ ...record, at: session.startedAt }))).slice(0, 4);
  $('#body-sub').textContent = '';
  $('#body-slot').innerHTML = `
    ${state.sessions.some(session => session.entries?._unitConversion?.preview) ? '<p class="strength-preview-notice" role="status">Copia de revisión · Sin cambios en tu cuenta</p>' : ''}
    <div class="strength-controls"><div class="seg strength-mode" role="group" aria-label="Vista del mapa"><button data-strength-mode="progress" aria-pressed="${mode === 'progress'}" class="${mode === 'progress' ? 'on' : ''}">Carga</button><button data-strength-mode="coverage" aria-pressed="${mode === 'coverage'}" class="${mode === 'coverage' ? 'on' : ''}">Series</button></div>
    <select id="strength-region" aria-label="Zona muscular">${muscles.map(([group, label]) => `<option value="${group}" ${group === selectedRegion ? 'selected' : ''}>${label}</option>`).join('')}</select></div>
    <section class="strength-body" aria-label="Mapa corporal"><div class="strength-atlas" id="strength-atlas">${muscleAtlas([])}</div><div class="strength-body-summary" id="strength-body-summary" aria-live="polite"></div></section>
    <div class="strength-map-legend"><span>Selección</span><span>Últimos 28 días</span><span>En el plan</span></div>
    <div class="strength-map-notes">${coverage.openSessions ? `<p>${plural(coverage.openSessions, 'sesión sin cerrar', 'sesiones sin cerrar')} · No incluida en la cobertura</p>` : ''}${coverage.missingSnapshots ? `<p>${plural(coverage.missingSnapshots, 'sesión sin plan original', 'sesiones sin plan original')}</p>` : ''}${coverage.unclassifiedSets ? `<p>${coverage.unclassifiedSets} series sin grupo asignado</p>` : ''}</div>
    <section class="strength-explorer" aria-label="Evolución de cargas"><div class="field"><label for="strength-movement">Ejercicio</label><select id="strength-movement"></select></div><div id="strength-context-slot"></div><details id="strength-history-chart" class="strength-history-chart"><summary>Historial de cargas</summary><div id="strength-trend"></div></details></section>
    <div id="strength-suggestion"></div><button class="text-action strength-preferences" id="strength-preferences">Sugerencias ${state.muscleSuggestions ? 'activadas' : 'desactivadas'}</button>
    ${records.length ? `<section class="strength-records" aria-label="Últimas marcas personales"><h3 class="section-title">Últimas marcas</h3>${records.map(record => `<button class="strength-pr" data-strength-session="${esc(record.sessionId)}"><span><strong>${esc(record.name)}</strong><small>${fmtDate(record.at, { day: 'numeric', month: 'short' })} · ${record.reps} reps · ${esc(record.label === 'Habitual' ? 'Tu equipo' : record.label)}</small></span><b>${record.previous} <span aria-hidden="true">→</span> ${record.load}</b></button>`).join('')}</section>` : ''}
    <label class="progress-search strength-search"><span>Buscar ejercicio</span><input id="strength-search" type="search" placeholder="Nombre del ejercicio" value="${esc(state.strengthQuery)}" autocomplete="off"></label>
    <div class="strength-exercises" id="strength-exercises"></div>
    <button class="btn btn-ghost" id="strength-all">Todos los ejercicios</button>
    ${trainingUI.insightsHtml()}`;
  const renderExercises = () => {
    const query = normalizeExercise(state.strengthQuery);
    const selected = exercises.filter(item => exerciseFocus(item.movement) === selectedRegion && matchesExerciseName(item.movement.name, query)).slice(0, query ? 30 : 5);
    $('#strength-exercises').innerHTML = selected.length ? selected.map(item => {
      const group = item.groups[0];
      const latest = group?.points.at(-1);
      const best = group ? Math.max(...group.points.map(point => point.load)) : null;
      const context = group ? `${group.record.reps} reps · ${esc(group.record.label === 'Habitual' ? 'Tu equipo' : group.record.label)}${group.note ? ` · ${esc(group.note)}` : ''}` : 'Registros sin comparación de carga';
      return `<button class="strength-exercise" data-strength-movement="${esc(item.movement.id)}" data-source-session="${esc(item.sessionId)}"><span><strong>${esc(item.movement.name)}</strong><small>${context}</small></span><span class="strength-values"><b>${latest ? latest.load : 'Ver'}</b><small>${best === null ? plural(item.sessions.size, 'sesión', 'sesiones') : `Mejor ${best}`}</small></span></button>`;
    }).join('') : query ? '<p class="training-caption">No hay ejercicios con ese nombre.</p>' : '';
    $$('[data-strength-movement]').forEach(button => { button.onclick = () => openMovementHistory(button.dataset.strengthMovement, button.dataset.sourceSession); });
  };
  $('#strength-search').oninput = event => { state.strengthQuery = event.target.value; renderExercises(); };
  $('#strength-all').onclick = openExerciseProgress;
  $('#strength-preferences').onclick = openTrainingPreferences;
  const chooser = $('#strength-movement');
  const renderBodyDetail = (point = null, record = null, points = []) => {
    const item = byGroup.get(selectedRegion);
    const title = `<span class="eyebrow">${esc(MUSCLE_GROUPS[selectedRegion])}</span>`;
    if (mode === 'coverage') {
      $('#strength-body-summary').innerHTML = `${title}<div class="series-comparison">
        <div class="strength-coverage-number"><span>Últimos 28 días</span><b>${item?.recordedDirect || 0}</b> directas<p>${item?.recordedSecondary || 0} secundarias</p></div>
        <div class="strength-plan-count"><span>Plan completo</span><b>${item?.plannedDirect || 0}</b> directas<p>${item?.plannedSecondary || 0} secundarias</p></div></div>`;
      return;
    }
    if (!point) {
      $('#strength-body-summary').innerHTML = `${title}<h3>Sin referencia de carga</h3>`;
      return;
    }
    const index = points.indexOf(point);
    const start = Math.max(0, Math.min(index - 3, points.length - 8));
    const samples = points.slice(start, start + 8);
    const chart = miniTrend(samples.map(sample => sample.load), index - start);
    $('#strength-body-summary').innerHTML = `<div class="strength-reading"><div>${title}<div class="reading-value"><div class="strength-body-load"><b>${point.load}</b></div><span>× ${record.reps} reps</span></div><p>${fmtDate(point.at, { day: 'numeric', month: 'short' })}</p></div>${chart}</div>`;
  };
  const renderSelected = () => {
      const item = chooser.value === '' ? null : exercises[Number(chooser.value)];
      if (!item) {
        $('#strength-context-slot').innerHTML = '';
        $('#strength-trend').innerHTML = '<p class="training-caption">Sin cargas comparables para esta zona.</p>';
        renderBodyDetail();
        return;
      }
      state.strengthSelection = item.key;
      $('#strength-context-slot').innerHTML = item.groups.length > 1 ? `<div class="field"><label for="strength-context">Equipo y repeticiones</label><select id="strength-context">${item.groups.map((group, index) => `<option value="${index}">${esc(loadGroupLabel(group, index))}</option>`).join('')}</select></div>` : '';
      const renderTrend = () => {
        const group = item.groups[Number($('#strength-context')?.value || 0)];
        $('#strength-trend').innerHTML = group ? loadTrendHtml(group) : '<p class="training-caption">Sin registros de carga comparables para este ejercicio.</p>';
        if (group) bindLoadTrend($('#strength-trend'), group, (point, record) => renderBodyDetail(point, record, group.points));
        else renderBodyDetail();
      };
      if ($('#strength-context')) $('#strength-context').onchange = renderTrend;
      renderTrend();
  };
  const renderRegion = () => {
    state.strengthRegion = selectedRegion;
    $('#strength-region').value = selectedRegion;
    const available = exercises.map((item, index) => ({ item, index })).filter(({ item }) => exerciseFocus(item.movement) === selectedRegion);
    chooser.innerHTML = available.length ? available.map(({ item, index }) => `<option value="${index}">${esc(item.movement.name)}</option>`).join('') : '<option value="">Sin ejercicios registrados</option>';
    chooser.disabled = !available.length;
    const previous = available.find(({ item }) => item.key === state.strengthSelection) || available.find(({ item }) => item.groups.length);
    if (previous) chooser.value = String(previous.index);
    $('#strength-atlas').dataset.mode = mode;
    $$('#strength-atlas [data-region]').forEach(region => {
      const item = byGroup.get(region.dataset.region);
      region.dataset.coverage = item?.recordedDirect || item?.recordedSecondary ? 'recorded' : item?.plannedDirect || item?.plannedSecondary ? 'planned' : 'none';
      region.classList.toggle('selected', region.dataset.region === selectedRegion);
      region.setAttribute('aria-pressed', String(region.dataset.region === selectedRegion));
    });
    const totals = byGroup.get(selectedRegion);
    const suggestion = !state.routine.length ? 'Sin plan activo para revisar.' : !totals?.plannedDirect && !totals?.plannedSecondary ? 'Esta zona no aparece en el plan activo. Puedes revisarla como prioridad, si encaja con tu objetivo.' : !totals?.recordedDirect && !totals?.recordedSecondary ? 'La zona está en tu plan, pero no hay series registradas en los últimos 28 días. Revisa primero las sesiones pendientes.' : 'La zona tiene trabajo registrado. Puedes elegirla como prioridad personal, sin añadir series automáticamente.';
    $('#strength-suggestion').innerHTML = state.muscleSuggestions ? `<section class="strength-suggestion"><span class="eyebrow">Sugerencia opcional</span><p>${suggestion}</p><button class="text-action" id="strength-prioritize">Revisar prioridad en nueva rutina</button></section>` : '';
    if ($('#strength-prioritize')) $('#strength-prioritize').onclick = () => openRoutineGenerator({ priorityGroup: selectedRegion, focus: 'full', days: state.profile.daysPerWeek });
    renderSelected(); renderExercises();
  };
  chooser.onchange = renderSelected;
  $('#strength-region').onchange = event => { selectedRegion = event.target.value; renderRegion(); };
  const keyboardRegions = new Set();
  $$('#strength-atlas [data-region]').forEach(region => {
    region.setAttribute('role', 'button'); region.setAttribute('tabindex', keyboardRegions.has(region.dataset.region) ? '-1' : '0');
    keyboardRegions.add(region.dataset.region);
    region.setAttribute('aria-label', MUSCLE_GROUPS[region.dataset.region]);
    region.onclick = () => { selectedRegion = region.dataset.region; renderRegion(); };
    region.onkeydown = event => { if (['Enter', ' '].includes(event.key)) { event.preventDefault(); region.onclick(); } };
  });
  $('#strength-atlas svg').setAttribute('role', 'group');
  $$('[data-strength-mode]').forEach(button => { button.onclick = () => {
    mode = state.strengthMode = button.dataset.strengthMode;
    $('#strength-atlas').dataset.mode = mode;
    $$('[data-strength-mode]').forEach(item => { item.classList.toggle('on', item === button); item.setAttribute('aria-pressed', String(item === button)); });
    renderSelected();
  }; });
  $$('[data-strength-session]').forEach(button => { button.onclick = () => showSessionDetail(button.dataset.strengthSession); });
  trainingUI.bindInsights($('#body-slot'), closeSheet);
  renderRegion();
}

function miniTrend(values, selected = values.length - 1) {
  if (values.length < 2 || !values.every(Number.isFinite) || !Number.isFinite(values[selected])) return '';
  const min = Math.min(...values), span = Math.max(...values) - min;
  const points = values.map((value, index) => [8 + 128 * index / (values.length - 1), span ? 48 - 40 * (value - min) / span : 28]);
  const [cx, cy] = points[selected];
  const line = points.map(pair => pair.join(',')).join(' ');
  return `<svg class="mini-trend" viewBox="0 0 144 56" role="img" aria-label="${values.length} registros: ${values.join(', ')}">
    <polygon points="8,54 ${line} 136,54" fill="currentColor" opacity=".09"/>
    <polyline points="${line}" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="${cx}" cy="${cy}" r="8" fill="currentColor" opacity=".18"/><circle cx="${cx}" cy="${cy}" r="4" fill="currentColor"/></svg>`;
}

function renderConsistency() {
  const finished = state.sessions.filter(session => session.finishedAt && !session.deletedAt && session.startedAt <= Date.now());
  const goal = state.profile.daysPerWeek;
  const attendance = attendanceSessions(finished);
  const weekly = attendance.filter(session => session.startedAt >= weekStart(Date.now())).length;
  const weeks = Array.from({ length: 6 }, (_, index) => {
    const start = new Date(weekStart(Date.now())); start.setDate(start.getDate() - (5 - index) * 7);
    const end = new Date(start); end.setDate(end.getDate() + 7);
    return { at: start.getTime(), count: attendance.filter(session => session.startedAt >= start.getTime() && session.startedAt < end.getTime()).length };
  });
  const dates = new Map();
  for (const session of finished) {
    const key = dateKey(session.startedAt);
    dates.set(key, (dates.get(key) || 0) + 1);
  }
  const today = dateKey(Date.now());
  const streak = calcWeekStreak(attendance);
  $('#body-sub').textContent = '';
  $('#body-slot').innerHTML = `<section class="week-pulse">
    <div class="week-ring" role="progressbar" aria-label="Objetivo semanal de días activos" aria-valuemin="0" aria-valuemax="${goal}" aria-valuenow="${Math.min(weekly, goal)}" aria-valuetext="${weekly} de ${plural(goal, 'día', 'días')}">
      <svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="51"/><circle cx="60" cy="60" r="51" pathLength="100" stroke-dasharray="${Math.min(100, weekly / goal * 100)} 100" stroke-linecap="${weekly ? 'round' : 'butt'}"/></svg>
      <strong>${weekly}<small> / ${goal}</small></strong></div>
    <div><span class="eyebrow">Esta semana</span><h2>${weekly >= goal ? 'Meta cumplida' : weekly ? plural(goal - weekly, 'día pendiente', 'días pendientes') : `Meta: ${plural(goal, 'día', 'días')}`}</h2>${streak ? `<span>Racha de ${plural(streak, 'semana', 'semanas')}</span>` : ''}</div>
    </section><h2 class="section-title">Últimas seis semanas</h2>
    <div class="week-axis" aria-hidden="true"><span></span>${['L','M','X','J','V','S','D'].map(label => `<span>${label}</span>`).join('')}</div>
    <div class="consistency-weeks">${weeks.map(week => `<div><span>${fmtDate(week.at, { day: 'numeric', month: 'short' })}</span>${Array.from({length: 7}, (_, offset) => {
      const date = new Date(week.at); date.setDate(date.getDate() + offset);
      const key = dateKey(date.getTime()), count = dates.get(key) || 0;
      return `<span class="week-dot${count ? ' trained' : ''}${key === today ? ' current' : ''}${key > today ? ' future' : ''}" role="img" aria-label="${fmtDate(date)}: ${key > today ? 'pendiente' : plural(count, 'sesión', 'sesiones')}"></span>`;
    }).join('')}<b aria-label="${week.count} de ${plural(goal, 'día', 'días')}">${week.count}</b></div>`).join('')}</div>
    <div class="history-totals consistency-totals"><div><strong>${finished.length}</strong><span>Sesiones totales</span></div><div><strong>${dates.size}</strong><span>Días activos</span></div></div>`;
}

function renderBody() {
  renderInBodyReminder();
  $$('#view-body [data-stats]').forEach(button => {
    const selected = button.dataset.stats === state.statsTab;
    button.classList.toggle('on', selected);
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    button.onclick = () => { state.statsTab = button.dataset.stats; renderBody(); };
    button.onkeydown = event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const buttons = $$('#view-body [data-stats]');
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (buttons.indexOf(button) + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[index].click(); buttons[index].focus();
    };
  });
  $('#stats-panel').setAttribute('aria-labelledby', `stats-tab-${state.statsTab}`);
  $('#btn-add-measure').hidden = state.statsTab !== 'body';
  $('#stats-progress').hidden = state.statsTab !== 'consistency';
  if (state.statsTab === 'strength') { renderStrength(); return; }
  if (state.statsTab === 'consistency') { renderConsistency(); return; }
  const list = state.measures;
  $('#body-sub').textContent = list.length
    ? `${list.length} ${list.length === 1 ? 'medición registrada' : 'mediciones registradas'}`
    : 'Registra tu primer InBody';

  const slot = $('#body-slot');
  if (!list.length) {
    slot.innerHTML = `
      <div class="empty">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 20v-6M12 20V5M18 20v-9"/></svg>
        <p>Toma la foto de tu hoja InBody,<br />copia el texto con Live Text y pégalo aquí.</p>
      </div>`;
    return;
  }

  const latest = list[list.length - 1];
  const prev = list[list.length - 2];
  const chartFields = INBODY_FIELDS.filter(field => list.some(measure => Number.isFinite(measure.values[field.key]))).slice(0, 6);
  if (chartFields.length && !chartFields.some(field => field.key === state.chartMetric)) state.chartMetric = chartFields[0].key;
  const score = latest.values.score;
  const scoreDelta = Number.isFinite(score) && Number.isFinite(prev?.values.score) ? score - prev.values.score : null;
  const profileHtml = `<section class="player-status" aria-label="Estado físico y actividad">
    <div class="player-heading"><div><h2>Último InBody</h2><p class="player-date">${fmtDate(latest.at, { day: 'numeric', month: 'short', year: 'numeric' })}</p>${scoreDelta === null ? '' : `<p class="player-change">${scoreDelta === 0 ? 'Sin cambio' : `${scoreDelta > 0 ? '+' : ''}${scoreDelta} ${Math.abs(scoreDelta) === 1 ? 'punto' : 'puntos'}`} desde el anterior</p>`}</div><div class="player-emblem" aria-label="Puntuación InBody ${Number.isFinite(score) ? score : 'sin datos'}"><strong>${Number.isFinite(score) ? score : '—'}</strong><small>PUNTOS</small></div></div>
  </section>`;

  const heroHtml = INBODY_FIELDS.filter(f => f.primary).map(f => {
    const v = latest.values[f.key];
    const p = prev?.values[f.key];
    let delta = '<div class="md flat">—</div>';
    if (v !== undefined && p !== undefined) {
      const d = +(v - p).toFixed(1);
      const cls = d === 0 || f.key === 'weight' ? 'flat' : (f.better === 'down' ? (d < 0 ? 'good' : 'bad') : (d > 0 ? 'good' : 'bad'));
      delta = `<div class="md ${cls}">${d > 0 ? '↑' : d < 0 ? '↓' : ''} ${Math.abs(d).toFixed(1)}${f.percent ? ' pp' : ''}</div>`;
    }
    const trend = list.slice(-8).map(measure => measure.values[f.key]).filter(Number.isFinite);
    return `<button type="button" class="metric" data-metric="${f.key}" aria-pressed="${f.key === state.chartMetric}" ${Number.isFinite(v) ? '' : 'disabled'}>
        <div class="mv">${esc(formatValue(f.key, v))}</div>
        <div class="ml">${esc(f.label)}${f.key === 'weight' || f.key === 'smm' ? ' · kg' : ''}</div>
        ${Number.isFinite(v) ? miniTrend(trend) : ''}${delta}
      </button>`;
  }).join('');

  const attrsHtml = ATTRS.map(a => {
    const vals = list.map(m => m.values[a.key]).filter(Number.isFinite);
    const v = latest.values[a.key];
    if (v === undefined || vals.length < 2) return '';
    const min = Math.min(...vals), max = Math.max(...vals);
    const span = max - min;
    const raw = span ? (v - min) / span : 0.5;
    const pct = Math.round(raw * 100);
    const p = prev?.values[a.key];
    const d = p !== undefined ? +(v - p).toFixed(1) : null;
    const color = a.key === 'smm' ? 'var(--green)' : a.key === 'pbf' ? 'var(--orange)' : 'var(--cyan)';
    return `<div class="attr">
        <div class="attr-head">
          <span class="an">${esc(a.label)}</span>
          <span class="av">${esc(formatValue(a.key, v))}</span>
          ${d !== null ? `<span class="ad md flat">${d > 0 ? '+' : ''}${d}${a.key === 'pbf' ? ' pp' : ''}</span>` : ''}
        </div>
        <div class="attr-track" ${span ? `role="meter" aria-valuemin="${min}" aria-valuemax="${max}" aria-valuenow="${v}"` : 'role="img"'} aria-label="${esc(a.label)}: ${span ? 'posición en tu histórico' : 'sin variación'}"><div class="attr-fill" style="width:${pct}%;background:${color}"></div></div>
        <div class="attr-range"><span>Mín. ${esc(formatValue(a.key, min))}</span><span>${span ? `Máx. ${esc(formatValue(a.key, max))}` : 'Sin variación'}</span></div>
      </div>`;
  }).join('');

  const rest = INBODY_FIELDS.filter(f => !f.primary && latest.values[f.key] !== undefined).map(f =>
    `<div class="measure-row"><span class="mr-body"><strong style="text-transform:none">${esc(f.label)}</strong></span>
      <span style="font-size:16px;font-weight:700;font-variant-numeric:tabular-nums">${esc(formatValue(f.key, latest.values[f.key]))}</span></div>`
  ).join('');

  slot.innerHTML = `
    ${profileHtml}
    <div class="metric-hero">${heroHtml}</div>

    <h2 class="section-title">Evolución</h2>
    <div class="card chart-card">
      <select id="chart-field" aria-label="Métrica de evolución">
        ${chartFields.map(field => `<option value="${field.key}" ${field.key === state.chartMetric ? 'selected' : ''}>${esc(field.label)}</option>`).join('')}
      </select>
      ${sparkline(state.chartMetric)}
    </div>

    ${attrsHtml ? `<details class="stats-details attribute-panel"><summary>Histórico personal <span>Atributos</span></summary><div class="attrs">${attrsHtml}</div></details>` : ''}

    <details class="stats-details"><summary>Datos de la última medición <span>${fmtDate(latest.at, { day: 'numeric', month: 'short' })}</span></summary><div class="list-card">${rest || '<div class="measure-row"><span class="mr-body"><small>Sin datos adicionales</small></span></div>'}</div></details>

    <h2 class="section-title">Todas las mediciones</h2>
    <div class="list-card">${list.slice().reverse().map(m => `
      <button class="measure-row" data-measure="${esc(m.id)}">
        <span class="mr-body">
          <strong>${fmtDate(m.at, { day: 'numeric', month: 'long', year: 'numeric' })}</strong>
          <small>${esc(formatValue('weight', m.values.weight))} · ${esc(formatValue('pbf', m.values.pbf))} grasa · ${esc(formatValue('smm', m.values.smm))} músculo</small>
        </span>
        <svg width="8" height="14" viewBox="0 0 8 14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" style="color:var(--text-3)"><path d="M1 1l6 6-6 6"/></svg>
      </button>`).join('')}</div>`;

  const fieldPicker = $('#chart-field');
  function selectMetric(key) {
    state.chartMetric = fieldPicker.value = key;
    $$('#body-slot [data-metric]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.metric === key)));
    const chart = $('.chart-card .spark');
    if (chart) chart.outerHTML = sparkline(key);
    else renderBody();
  }
  fieldPicker.onchange = () => selectMetric(fieldPicker.value);
  $$('#body-slot [data-metric]').forEach(button => {
    button.onclick = () => {
      selectMetric(button.dataset.metric);
      $('.chart-card').scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    };
  });
  $$('.measure-row[data-measure]').forEach(r => {
    r.onclick = () => openMeasureSheet(state.measures.find(m => m.id === r.dataset.measure));
  });
}

function sparkline(key) {
  const pts = state.measures
    .filter(m => Number.isFinite(m.values[key]))
    .map(m => ({ x: m.at, y: m.values[key] }));

  if (pts.length < 2) {
    return `<p style="color:var(--text-3);font-size:13px;padding:22px 4px;text-align:center">
      Necesitas al menos 2 mediciones para ver la tendencia.</p>`;
  }

  const W = 360, H = 150, PAD_X = 30, PAD_TOP = 24, PAD_BOT = 28;
  const ys = pts.map(p => p.y);
  const min = Math.min(...ys), max = Math.max(...ys);
  const span = (max - min) || 1;
  const timeSpan = pts.at(-1).x - pts[0].x || 1;
  const sx = i => PAD_X + ((pts[i].x - pts[0].x) / timeSpan) * (W - PAD_X * 2);
  const sy = v => PAD_TOP + (1 - (v - min) / span) * (H - PAD_TOP - PAD_BOT);

  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${sx(i).toFixed(1)},${sy(p.y).toFixed(1)}`).join(' ');
  const area = `${line} L${sx(pts.length - 1).toFixed(1)},${H - PAD_BOT} L${PAD_X},${H - PAD_BOT} Z`;

  const dots = pts.map((p, i) => `
    <circle class="dot" cx="${sx(i).toFixed(1)}" cy="${sy(p.y).toFixed(1)}" r="3"><title>${esc(fmtDate(p.x))}: ${esc(formatValue(key, p.y))}</title></circle>
    ${pts.length <= 5 || i === 0 || i === pts.length - 1 ? `<text class="val" x="${sx(i).toFixed(1)}" y="${(sy(p.y) - 10).toFixed(1)}" text-anchor="middle">${esc(formatValue(key, p.y))}</text>
    <text class="lbl" x="${sx(i).toFixed(1)}" y="${H - 6}" text-anchor="middle">${new Date(p.x).toLocaleDateString('es-MX', { day: 'numeric', month: 'short' })}</text>` : ''}`).join('');

  return `<svg class="spark" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(fieldMeta(key).label)}: ${esc(formatValue(key, pts[0].y))} a ${esc(formatValue(key, pts.at(-1).y))}">
      <defs><linearGradient id="sparkgrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.28"/>
        <stop offset="100%" stop-color="var(--accent)" stop-opacity="0"/>
      </linearGradient></defs>
      <path class="area" d="${area}"/>
      <path class="line" d="${line}"/>
      ${dots}
    </svg>`;
}

function measureFieldsHtml(values, parsedKeys = [], fixedKeys = [], fields = INBODY_FIELDS) {
  return `<div class="field-grid">${fields.map(f => {
    const cls = fixedKeys.includes(f.key) ? ' fixed' : (parsedKeys.includes(f.key) ? ' parsed' : '');
    return `
    <div class="field${cls}">
      <label for="fld-${f.key}">${esc(f.label)}${f.percent ? ' (%)' : ''}${fixedKeys.includes(f.key) ? ' · corregido' : ''}</label>
      <input id="fld-${f.key}" data-field="${f.key}" inputmode="decimal" autocomplete="off"
             value="${esc(values[f.key] ?? '')}" placeholder="—" />
    </div>`;
  }).join('')}</div>`;
}

function checksHtml(values) {
  const checks = consistency(values);
  if (!checks.length) return '';
  return `<div class="checks">${checks.map(c => `
    <div class="check ${c.ok ? 'ok' : 'bad'}">
      <span class="ci">${c.ok ? '✓' : '!'}</span>
      <span class="cl">${esc(c.label)}</span>
      <span class="cv">${c.ok ? esc(String(c.actual)) : `${esc(String(c.actual))} ≠ ${esc(String(c.expected))}`}</span>
    </div>`).join('')}</div>`;
}

function openNewMeasure() {
  openSheet(`
    <div class="grabber"></div>
    <h2>Nueva medición</h2>
    <ol class="steps">
      <li>Abre la foto del InBody en <b>Fotos</b>.</li>
      <li>Toca el icono de texto (abajo a la derecha) → <b>Seleccionar todo</b> → <b>Copiar</b>.</li>
      <li>Pega aquí abajo y toca <b>Analizar</b>.</li>
    </ol>
    <textarea class="paste-area" id="paste-area" placeholder="Pega aquí el texto de la hoja InBody…"></textarea>
    <button class="btn btn-primary" id="btn-parse">Analizar texto</button>
    <button class="btn btn-ghost" id="btn-manual">Capturar a mano</button>
  `);
  $('#btn-parse').onclick = () => {
    const txt = $('#paste-area').value;
    if (!txt.trim()) return toast('Pega primero el texto');
    const lastHeight = state.measures.at(-1)?.values.height;
    const { values, at, missing, fixed } = parseInBody(txt, lastHeight);
    const found = INBODY_FIELDS.length - missing.length;
    if (!found) return toast('No reconocí ningún dato. Revisa el texto o captúralo a mano.');
    openMeasureForm({ at: at ?? Date.now(), values }, Object.keys(values), fixed);
    toast(fixed.length
      ? `${found}/${INBODY_FIELDS.length} datos · corregí ${fixed.map(k => fieldMeta(k).label).join(', ')}`
      : `${found} de ${INBODY_FIELDS.length} datos reconocidos`);
  };
  $('#btn-manual').onclick = () => openMeasureForm({ at: Date.now(), values: {} }, []);
}

function openMeasureForm(measure, parsedKeys, fixedKeys = []) {
  const dateStr = new Date(measure.at - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  openSheet(`
    <div class="grabber"></div>
    <h2>${measure.id ? 'Editar medición' : 'Revisa los datos'}</h2>
    ${parsedKeys.length ? `<p>${parsedKeys.length} datos detectados${fixedKeys.length ? ` · ${fixedKeys.length} por revisar` : ''}</p>` : ''}
    <div id="checks-slot">${checksHtml(measure.values)}</div>
    <div class="field" style="margin-bottom:14px">
      <label for="fld-date">Fecha de la prueba</label>
      <input id="fld-date" type="date" value="${dateStr}" style="font-size:17px" />
    </div>
    ${measureFieldsHtml(measure.values, parsedKeys, fixedKeys, INBODY_FIELDS.filter(field => field.primary))}
    <details class="measure-details" ${fixedKeys.some(key => !fieldMeta(key).primary) ? 'open' : ''}><summary>Datos adicionales</summary>${measureFieldsHtml(measure.values, parsedKeys, fixedKeys, INBODY_FIELDS.filter(field => !field.primary))}</details>
    <div class="sheet-form-actions"><button class="btn btn-primary" id="btn-save-measure">Guardar medición</button><button class="btn btn-ghost" id="btn-cancel-measure">Cancelar</button></div>
    ${measure.id ? '<button class="session-delete" id="btn-del-measure">Eliminar medición</button>' : ''}
  `);

  const readValues = () => {
    const values = {};
    $$('#sheet input[data-field]').forEach(inp => {
      const raw = inp.value.replace(',', '.').trim();
      if (raw === '') return;
      const n = Number(raw);
      if (Number.isFinite(n)) values[inp.dataset.field] = n;
    });
    return values;
  };

  $$('#sheet input[data-field]').forEach(inp => {
    inp.addEventListener('input', () => { inp.removeAttribute('aria-invalid'); $('#checks-slot').innerHTML = checksHtml(readValues()); });
  });

  $('#btn-cancel-measure').onclick = closeSheet;

  let savingMeasure = false;
  $('#btn-save-measure').onclick = async () => {
    if (savingMeasure) return;
    const invalid = $$('#sheet input[data-field]').find(input => {
      const raw = input.value.replace(',', '.').trim();
      const meta = fieldMeta(input.dataset.field);
      const value = Number(raw);
      return raw && (!/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw) || !Number.isFinite(value) || (meta.range && (value < meta.range[0] || value > meta.range[1])));
    });
    if (invalid) {
      const details = invalid.closest('details');
      if (details) details.open = true;
      invalid.setAttribute('aria-invalid', 'true');
      invalid.focus();
      toast(`Revisa ${fieldMeta(invalid.dataset.field).label.toLowerCase()}`);
      return;
    }
    const values = readValues();
    if (!Object.keys(values).length) return toast('Captura al menos un dato');

    const d = $('#fld-date').value;
    if (!d || !Number.isFinite(new Date(`${d}T12:00:00`).getTime())) { $('#fld-date').focus(); return toast('Selecciona una fecha válida'); }
    const at = d ? new Date(`${d}T12:00:00`).getTime() : measure.at;
    const sameDay = state.measures.find(m => m.id !== measure.id &&
      new Date(m.at).toDateString() === new Date(at).toDateString());
    const saveButton = $('#btn-save-measure');
    savingMeasure = true;
    saveButton.disabled = true;
    try {
    if (sameDay) {
      const ok = await confirmSheet({
        title: 'Ya hay una medición ese día',
        body: 'Se reemplazará la que ya tenías con esa fecha.',
        confirm: 'Reemplazar', cancel: 'Cancelar'
      });
      if (!ok) return;
    }

    const rec = { id: sameDay?.id || measure.id || uid(), at, values };
    await db.putMeasure(rec);
    if (sameDay && measure.id && measure.id !== sameDay.id) await db.deleteMeasure(measure.id);
    state.measures = state.measures.filter(m => m.id !== rec.id && m.id !== measure.id).concat(rec).sort((a, b) => a.at - b.at);
    closeSheet();
    renderBody();
    toast('Medición guardada');
    sync.syncQuietly();
    } catch {
      toast('No se pudo guardar la medición. Revisa el almacenamiento.');
    } finally {
      savingMeasure = false;
      saveButton.disabled = false;
    }
  };

  if (measure.id) {
    $('#btn-del-measure').onclick = async () => {
      const accepted = await confirmSheet({ title: 'Eliminar medición', body: 'Se eliminará este InBody. El cambio también se enviará a tus dispositivos al sincronizar.', confirm: 'Eliminar', cancel: 'Conservar', danger: true });
      if (!accepted) return;
      await db.deleteMeasure(measure.id);
      scheduleAccountBackup();
      state.measures = state.measures.filter(m => m.id !== measure.id);
      closeSheet();
      renderBody();
      toast('Medición eliminada', { label: 'Deshacer', fn: async () => {
        const restored = { ...measure };
        delete restored.deletedAt;
        await db.putMeasure(restored);
        scheduleAccountBackup();
        state.measures.push(restored);
        state.measures.sort((first, second) => first.at - second.at);
        renderBody();
      } });
    };
  }
}

function openMeasureSheet(measure) {
  if (!measure) return;
  const units = { weight: 'kg', smm: 'kg', bfm: 'kg', ffm: 'kg', tbw: 'L', protein: 'kg', minerals: 'kg', bmr: 'kcal', intake: 'kcal', idealWeight: 'kg', weightCtrl: 'kg', fatCtrl: 'kg', muscleCtrl: 'kg', height: 'cm' };
  openSheet(`<h2>Medición InBody</h2><p>${fmtDate(measure.at, { day: 'numeric', month: 'long', year: 'numeric' })}</p>
    <dl class="measurement-summary">${INBODY_FIELDS.filter(field => measure.values[field.key] !== undefined).map(field => `<div><dt>${esc(field.label)}</dt><dd>${esc(formatValue(field.key, measure.values[field.key]))}${units[field.key] ? ` <small>${units[field.key]}</small>` : ''}</dd></div>`).join('')}</dl>
    <div class="sheet-form-actions"><button class="btn btn-primary" id="measure-edit">Editar medición</button><button class="btn btn-ghost" id="measure-close">Cerrar</button></div>`);
  $('#measure-edit').onclick = () => openMeasureForm(measure, []);
  $('#measure-close').onclick = closeSheet;
}

/* ---------- Terminar sesión ---------- */

function achievementProgress(session) {
  if (sessionDay(session)) return sessionProgress(session);
  return { done: Object.values(session.entries || {}).filter(Array.isArray).flat().filter(recordedSet).length, total: 0 };
}

function achievementState() {
  return trainingAchievements(state.sessions, achievementProgress, state.profile.daysPerWeek);
}

function openFunctions() {
  const topics = [
    ['Crear rutina con mis ejercicios', 'De tus planes del gym a un borrador propio', 'Importa el PDF o texto del gym, revísalo y guarda la rutina. Después, en Mis rutinas, puedes crear una propuesta usando por defecto solo los ejercicios de tus planes guardados. Incluir fichas personales o catálogo requiere elegir esa fuente. El borrador se revisa en el editor y se guarda como una rutina nueva, inicialmente inactiva.', 'No usa IA ni prescribe cargas. Conserva series, reps y descansos de las fuentes y avisa si faltan opciones. Las rutinas sincronizadas incluyen sus ejercicios; los favoritos y demás detalles de las fichas solo están en este dispositivo y en el respaldo JSON.', null],
    ['Descanso y pantalla', 'Tus preferencias, sin tocar el plan', 'Desde Ajustes o el menú del entrenamiento puedes guardar 30, 45, 60 segundos o un valor personalizado. El descanso del bloque tiene prioridad; cambiar la preferencia no reinicia el contador actual. La pantalla puede mantenerse despierta durante la vista de entrenamiento si activas la opción y el navegador lo permite.', 'El descanso sigue siendo silencioso. El sistema puede liberar la pantalla y no se garantiza en segundo plano. Con tu cuenta conectada, las preferencias se sincronizan al terminar la sesión.', null],
    ['Mi gym y favoritos', 'Fichas privadas y fáciles de encontrar', 'En Ejercicios puedes crear una ficha personal desde el catálogo o editar una tuya. Lugar o colección, zona, etiquetas y favoritos son opcionales. Los favoritos aparecen primero en el selector; puedes buscar por estos campos y filtrar por lugar. El último registro se obtiene del historial con ese nombre.', 'No modifica rutinas ni marcas anteriores, no adivina unidades ni confirma disponibilidad de equipo. Usa nombres diferentes para distinguir máquinas. Con tu cuenta conectada, las fichas se respaldan en Supabase.', null],
    ['Actividad anual', 'Tu constancia en doce meses', 'En Historial, Tu año de entrenamiento reúne las sesiones finalizadas por mes. Elige otro año o toca un mes para abrir sus fechas y registros. Varias sesiones el mismo día cuentan por separado, pero ese día cuenta una sola vez como activo.', 'Es actividad registrada, no intensidad ni cumplimiento de objetivos. No borra ni reinicia el historial al cambiar de año.', null],
    ['Progreso por ejercicio', 'Tus cargas a lo largo del tiempo', 'Stats tiene vistas Fuerza, Cuerpo y Constancia. En Fuerza aparecen cargas, últimas marcas, búsqueda y observaciones. Cada curva usa la mayor carga registrada por sesión con las mismas reps y contexto. El acceso de Historial se conserva. Al terminar verás los PR superados, con marca anterior y nueva; solo se muestra el mejor de cada contexto.', 'No es un nivel de fuerza ni una estimación de 1RM. No convierte kg o lb ni puede detectar cambios de máquina o escala no registrados. Una reimportación con ID nuevo conserva la referencia si la coincidencia del ejercicio y su contexto es única. Nunca se inventan metadatos antiguos.', null],
    ['Editar sesiones anteriores', 'Completar lo que hiciste y corregir el registro', 'Abre una fecha en Historial, entra a la sesión y toca Editar sesión. Puedes completar pesos vacíos, corregir reps, marcar o desmarcar series realizadas y ajustar la nota y duración. Guardar aplica todos los cambios juntos; los resúmenes y récords se recalculan. El corrector rápido de un peso sigue disponible.', 'Se conservan las fechas, la copia del plan y las unidades conocidas. No se inventan ejercicios que no estén en el registro ni se cambia la rutina activa. Cancelar descarta los cambios tras confirmación. Un error mantiene el formulario y un cambio concurrente impide sobrescribirlo. Guardado local no significa sincronización remota confirmada.', null],
    ['Rutina desde PDF', 'Del documento a un plan editable', 'Carga el PDF de tu coach: la app extrae los días, ejercicios, series y reps en este dispositivo. Revisa los avisos y corrige el resultado antes de guardar. Un nuevo ciclo separa el balance del plan anterior sin cambiar tus sesiones pasadas.', 'Necesita un PDF con texto; para un escaneo usa Live Text y pega el contenido. No interpreta todos los diseños ni sustituye la revisión.', 'guide-pdf.png'],
    ['Sugerencias de carga', 'Solo cuando hay evidencia para subir', 'Muestra una propuesta tras tres entrenamientos completos en días distintos, con las reps altas del plan y el mismo patrón de cargas por serie: primera con primera, segunda con segunda. No exige que todas usen un único peso. Busca en las últimas seis semanas, en el mismo ciclo, con un registro en las últimas dos. Mantener o bajar no produce un panel; la propuesta puede quedar visible para la próxima sesión.', 'No propone cifras ni cambia tu plan. Las indicaciones de peso mínimo, ligero, no exigente o sin peso impiden una subida automática; las molestias mantienen su advertencia. Las reps precargadas no miden esfuerzo ni garantizan que debas subir. Tres sesiones es una regla prudente de la app, no una prescripción clínica individual.', 'guide-load.png'],
    ['Muscle Battery', 'La carga reciente de cada grupo muscular', 'Su acceso está al inicio de Stats, junto a Muscle Work. Reúne las series de carga de tus sesiones finalizadas durante los últimos 14 días, distribuye la participación muscular y reduce su peso con el tiempo. Puedes seleccionar una zona en el mapa o en la lista. El detalle de Tu balance se conserva.', 'Es una estimación, no una batería real ni permiso para volver a entrenar. No conoce tu sueño, alimentación, dolor o fatiga; sin registros suficientes no puede valorar una zona. No es una medición de fuerza ni de recuperación.', null],
    ['Tendencias', 'Comparaciones con registros visibles', 'En Fuerza y Tu balance puedes ver una comparación reciente desde dos fechas con la misma primera serie, reps, equipo y ciclo. Se etiqueta como comparación puntual. Con seis sesiones comparables en al menos dos semanas puede mostrar carga estable o un cambio sostenido: tres anteriores frente a tres recientes, al menos un 5% y sin solapamiento. Cada observación abre sus sesiones de origen.', 'Separa unidad y origen de reps: precargadas o ajustadas. No mezcla ciclos, no analiza asistencia ni afirma que ganaste o perdiste fuerza. Las comparaciones puntuales no afectan Muscle Battery. Si faltan referencias, lo explica sin completar datos antiguos.', null],
    ['Tu balance', 'Tu entrenamiento por día, semana, mes o ciclo', 'Reúne sesiones, tiempo registrado, series realizadas y participación muscular del período. Muscle Work también tiene acceso directo al inicio de Stats, con mapa y selección de zonas por día, semana, mes o ciclo. Se mantienen los ajustes de reps frente al plan y las sugerencias de revisar ese objetivo cuando se repiten.', 'El cumplimiento cuenta series registradas, no mide técnica ni intensidad. Las series ponderadas por músculo no son kilos ni un nivel de fuerza. Dejar las reps precargadas no activa la revisión semanal; la app no cambia el plan automáticamente.', null],
    ['Mapa muscular', 'Los músculos de cada ejercicio', 'La ficha del ejercicio señala las zonas principales y secundarias y ofrece un enlace a Google Imágenes. El mapa de cada día reúne los grupos musculares de tu rutina para mostrar su enfoque.', 'Es orientativo: la técnica y la variante influyen. Identificar los músculos de un ejercicio no indica si están recuperados ni sustituye una valoración profesional.', null],
    ['Evolución InBody', 'Mediciones que puedes comparar', 'Pega el texto de tu hoja InBody para revisar y guardar sus mediciones. Stats reúne peso, músculo, grasa y puntuación, y dibuja su evolución entre fechas. Puedes comprobar el resumen antes de confirmar los datos.', 'La lectura depende del texto disponible y puede necesitar correcciones. Las tendencias reflejan mediciones, no resultados atribuibles a una sola sesión.', 'guide-inbody.png'],
    ['Trofeos y etapas', 'Tu colección crece contigo', 'Ocho etapas reúnen tus insignias de entrenamiento. Cuatro medallas de una etapa abren la siguiente. Cada insignia guarda su requisito y tu avance; al terminar una sesión aparecen los nuevos logros que ganaste.', 'Se calculan desde tu historial: no necesitas registrar marcas máximas ni entrenar todos los días. Si eliminas sesiones, el progreso se recalcula.', null]
  ];
  openSheet(`<h2>Funciones especiales</h2><div class="functions-guide">${topics.map(([title, subtitle, description, limitation, image]) => `<details><summary><span>${esc(title)}<small>${esc(subtitle)}</small></span></summary>${image ? `<figure class="function-example"><img src="data/${image}" width="440" height="320" loading="lazy" alt="Ejemplo de ${esc(title)} con datos ficticios"><figcaption>Ejemplo · Datos ficticios</figcaption></figure>` : ''}<p>${esc(description)}</p><p class="function-limit">${esc(limitation)}</p></details>`).join('')}</div>`);
}

function openAchievements() {
  const { stages, current } = achievementState();
  const categories = ['Sesiones', 'Días', 'Series', 'Planes', 'Semanas', 'Constancia'];
  openSheet(`<div class="trophy-room"><div class="trophy-room-heading"><h2>Trofeos</h2><span class="eyebrow">Etapa ${current.index + 1} · ${esc(current.title)}</span></div>
    <nav class="trophy-path" aria-label="Etapas de la colección">${stages.map(stage => `<button type="button" data-stage="${stage.index}" class="path-node${stage.completed ? ' cleared' : ''}${stage.available ? '' : ' locked'}" aria-label="${esc(stage.title)}: ${stage.completed ? 'superada' : stage.available ? 'actual' : 'bloqueada'}" aria-pressed="${stage.index === current.index}" ${stage.index === current.index ? 'aria-current="step"' : ''} title="${esc(stage.title)}"><span>${stage.index + 1}</span></button>`).join('')}</nav>
    <div id="trophy-stage"></div></div>`);
  const renderStage = index => {
    const stage = stages[index];
    const stageStatus = stage.completed ? 'Etapa superada' : stage.available ? `${stage.count} / 4 medallas para ${index === stages.length - 1 ? 'completar Legado' : 'avanzar'}` : `Se abre al superar ${stages[index - 1].title}`;
    $('#trophy-stage').innerHTML = `<section class="trophy-world" data-rank="${index}">
      <header class="trophy-world-header"><span class="eyebrow">${stage.available ? 'Colección' : 'Etapa bloqueada'} ${String(index + 1).padStart(2, '0')}</span><h3>${esc(stage.title)}</h3><div class="stage-gems" aria-hidden="true">${Array.from({ length: 4 }, (_, gem) => `<i class="${gem < stage.count ? 'earned' : ''}"></i>`).join('')}</div><p>${esc(stageStatus)}</p></header>
      <div class="medal-grid">${stage.badges.map((badge, badgeIndex) => `<button type="button" class="medal${badge.unlocked ? ' earned' : ''}" data-badge="${badgeIndex}" aria-expanded="false" aria-controls="medal-detail" aria-label="${esc(badge.title)}: ${badge.unlocked ? 'conseguido' : stage.available ? 'pendiente' : 'bloqueado'}" style="--medal-order:${badgeIndex}"><span class="medal-art" data-medal="${badgeIndex}" aria-hidden="true"><img class="trophy-icon" src="icons/${badgeIndex === 3 ? 'clipboard-check' : 'trophy'}.svg" alt="" width="30" height="30"><b>${badge.target}</b>${badge.unlocked ? '<span class="medal-check">✓</span>' : ''}</span><strong>${esc(badge.title)}</strong><small>${categories[badgeIndex]}</small></button>`).join('')}</div>
      <div id="medal-detail" class="medal-reveal" hidden></div></section>`;
    $$('.path-node').forEach(button => button.setAttribute('aria-pressed', String(Number(button.dataset.stage) === index)));
    $$('.medal').forEach(button => {
      button.onclick = () => {
        const expanded = button.getAttribute('aria-expanded') === 'true';
        $$('.medal').forEach(item => item.setAttribute('aria-expanded', 'false'));
        const detail = $('#medal-detail');
        if (expanded) {
          disclose(detail, false);
          return;
        }
        button.setAttribute('aria-expanded', 'true');
        const badge = stage.badges[Number(button.dataset.badge)];
        disclose(detail, true, () => {
          detail.innerHTML = `<div class="medal-detail"><span class="eyebrow">${badge.unlocked ? 'Conseguido' : stage.available ? 'En progreso' : 'Bloqueado'}</span><h4>${esc(badge.title)}</h4><p>${esc(badge.description)}</p><div><progress value="${badge.value}" max="${badge.target}" aria-label="${esc(badge.title)}"></progress><b>${badge.value} / ${badge.target}</b></div>${!stage.available ? `<small>${esc(stageStatus)}</small>` : ''}</div>`;
        }, () => {
          if (button.getAttribute('aria-expanded') !== 'true' || !$('#sheet-backdrop').classList.contains('show')) return;
          const sheet = $('#sheet');
          const bounds = detail.getBoundingClientRect();
          const visibleTop = $('.sheet-toolbar').getBoundingClientRect().bottom + 12;
          const overflow = bounds.bottom - sheet.getBoundingClientRect().bottom + 20;
          const distance = Math.min(overflow, bounds.top - visibleTop);
          if (distance > 1) sheet.scrollBy({ top: distance, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
        });
        enterView(detail.firstElementChild, 0);
      };
    });
  };
  $$('.path-node').forEach(button => {
    button.onclick = () => {
      if (button.getAttribute('aria-pressed') === 'true') return;
      resizeContent($('#trophy-stage'), () => renderStage(Number(button.dataset.stage)));
      enterView($('.trophy-world-header'));
      button.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    };
  });
  renderStage(current.index);
  $('.path-node[aria-pressed="true"]').scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'instant' });
}

async function sessionForCorrection(id) {
  const original = await db.getSession(id);
  if (!original || original.deletedAt || !original.finishedAt) {
    throw new Error('Este entrenamiento ya no está disponible para corregirlo.');
  }
  return original;
}

function bindSessionCorrection(form, original, update, onSaved) {
  const errorText = form.querySelector('[role="alert"]');
  let saving = false;
  form.onsubmit = async event => {
    event.preventDefault();
    if (saving) return;
    errorText.textContent = '';
    let corrected;
    try {
      corrected = update(original);
    } catch (error) {
      errorText.textContent = error.message;
      return;
    }
    const controls = [...form.querySelectorAll('button, input, select, textarea'), $('#sheet .sheet-dismiss')];
    saving = true;
    sheetBusy = true;
    form.setAttribute('aria-busy', 'true');
    const restoreControls = freezeControls(controls);
    const submit = form.querySelector('[type="submit"]');
    const label = submit.textContent;
    submit.textContent = 'Guardando…';
    let saved;
    try {
      saved = await db.updateSession(original, () => corrected);
    } catch (error) {
      console.error('No se pudo guardar la corrección del entrenamiento.', error);
      errorText.textContent = error.name === 'SessionConflictError' ? error.message : 'No se pudo guardar. El valor sigue aquí; vuelve a intentarlo.';
    } finally {
      saving = false;
      sheetBusy = false;
      form.removeAttribute('aria-busy');
      restoreControls();
      submit.textContent = label;
    }
    if (!saved) return;
    state.sessions = state.sessions.map(item => item.id === saved.id ? saved : item);
    renderHistory();
    renderHome();
    if (state.session && state.view === 'workout') {
      const scroll = window.scrollY;
      renderBlocks(sessionDay(state.session));
      updateWorkoutHeader();
      window.scrollTo(0, scroll);
    }
    onSaved(saved);
    toast('Corrección guardada · En este dispositivo.');
    sync.syncQuietly();
  };
}

async function openHistorySessionEditor(id) {
  const token = sheetToken;
  let original;
  try { original = await sessionForCorrection(id); }
  catch (error) { toast(error.message); return; }
  if (token !== sheetToken) return;
  const fields = [];
  const blocks = original.routineSnapshot?.blocks ? [...original.routineSnapshot.blocks] : [];
  const knownIds = new Set(blocks.flatMap(block => block.movements.map(movement => movement.id)));
  const extra = Object.entries(original.entries).filter(([key, values]) => !key.startsWith('_') && Array.isArray(values) && !knownIds.has(key));
  if (extra.length) blocks.push({ sets: 0, movements: extra.map(([movementId, values], index) => ({
    id: movementId, name: `Ejercicio ${index + 1}`, kind: values.some(value => typeof value === 'string') ? 'weight' : 'check', reps: ''
  })) });
  const totalMinutes = Math.min(1440, Math.max(1, Math.round(sessionDuration(original) / 60000)));
  const rows = blocks.map(block => block.movements.map(movement => {
    const values = original.entries[movement.id] || [];
    const sets = Array.from({ length: Math.max(block.sets || 0, values.length) }, (_, index) => {
      const record = setRecord(original, movement.id, index);
      const weight = typeof values[index] === 'string' ? values[index] : '';
      const reps = record?.reps ?? original.entries._training?.repDrafts?.[movement.id]?.[index] ?? (weight.trim() === '' ? repPrescription(movement)?.max : null);
      const field = { movementId: movement.id, index, kind: movement.kind, value: movement.kind === 'weight' ? weight : values[index] === true,
        reps: Number.isInteger(reps) ? String(reps) : '', hasRecord: Boolean(record), hasDraft: Number.isInteger(original.entries._training?.repDrafts?.[movement.id]?.[index]), planReps: repPrescription(movement)?.max };
      const position = fields.push(field) - 1;
      const label = `${movement.name}, serie ${index + 1}`;
      if (movement.kind === 'weight') return `<div class="set${weight ? ' filled' : ''}" data-history-set="${position}">
        <span class="n">${index + 1}</span>
        <label class="set-reps"><input data-history-reps="${position}" type="number" min="1" max="99" step="1" inputmode="numeric" enterkeyhint="next" value="${field.reps}" aria-label="Reps de ${esc(label)}"><span>reps</span></label>
        <input data-history-weight="${position}" inputmode="decimal" enterkeyhint="next" autocomplete="off" placeholder="—" value="${esc(weight)}" aria-label="Peso de ${esc(label)}"></div>`;
      return `<label class="set check-set session-edit-check${field.value ? ' filled' : ''}" data-history-set="${position}">
        <input type="checkbox" data-history-check="${position}" ${field.value ? 'checked' : ''} aria-label="Realizada, ${esc(label)}">
        <span class="n">${index + 1}</span><span class="mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 13l4 4L19 7"/></svg></span></label>`;
    }).join('');
    return `<section class="session-edit-movement"><h3>${esc(movement.name)}</h3>${movement.reps ? `<p class="training-caption">${esc(movement.reps)}</p>` : ''}${movement.note ? `<div class="mv-note">${esc(movement.note)}</div>` : ''}<div class="sets">${sets}</div></section>`;
  }).join('')).join('');
  openSheet(`<span class="eyebrow">Tu historial</span><h2>Editar sesión</h2><p>${fmtDate(original.startedAt)}</p>
    ${!original.routineSnapshot ? '<p class="session-legacy">Sin copia del plan original. Solo se muestran los registros disponibles.</p>' : ''}
    <form id="history-session-form" novalidate><fieldset class="session-edit-duration"><legend>Duración</legend>
      <div class="field-grid"><label class="field"><span>Horas</span><input id="session-edit-hours" type="number" inputmode="numeric" enterkeyhint="next" min="0" max="24" step="1" placeholder="0" value="${Math.floor(totalMinutes / 60)}"></label><label class="field"><span>Minutos</span><input id="session-edit-minutes" type="number" inputmode="numeric" enterkeyhint="next" min="0" max="59" step="1" placeholder="0" value="${totalMinutes % 60}"></label></div></fieldset>
      <details class="session-edit-details"><summary>Nota de la sesión<span aria-hidden="true">${ED_ICON.down}</span></summary>
      <label class="field"><span>Nota</span><textarea id="session-edit-notes" rows="3" maxlength="5000">${esc(original.notes || '')}</textarea></label></details>
      ${rows || '<p class="training-caption">Sin series guardadas.</p>'}
      <div class="sheet-form-actions"><p class="correction-error" id="history-session-error" role="alert"></p><button class="btn btn-primary" type="submit">Guardar cambios</button><button class="btn btn-ghost" type="button" id="history-session-cancel">Cancelar</button></div></form>`);
  const form = $('#history-session-form');
  const back = () => showSessionDetail(id);
  form._onDiscard = back;
  form.oninput = event => {
    form.dataset.dirty = 'true';
    const input = event.target;
    const cell = input.closest('[data-history-set]');
    if (input.matches('[data-history-weight]')) cell.classList.toggle('filled', input.value.trim() !== '');
    if (input.matches('[data-history-check]')) cell.classList.toggle('filled', input.checked);
  };
  form.onchange = form.oninput;
  form.onkeydown = event => {
    if (event.key !== 'Enter' || event.isComposing || !event.target.matches('input:not([type="checkbox"])')) return;
    event.preventDefault();
    const inputs = [...form.querySelectorAll('input:not([type="checkbox"])')];
    const next = inputs[inputs.indexOf(event.target) + 1];
    if (next) next.focus();
    else event.target.blur();
  };
  $('#history-session-cancel').onclick = () => form.dataset.dirty === 'true' ? closeSheet() : back();
  bindSessionCorrection(form, original, current => {
    const invalid = form.querySelector(':invalid');
    if (invalid) {
      if (invalid.closest('details')) invalid.closest('details').open = true;
      invalid.focus();
      throw new Error('Revisa los valores marcados antes de guardar.');
    }
    const changes = { sets: [] };
    fields.forEach((field, position) => {
      const value = field.kind === 'weight' ? form.querySelector(`[data-history-weight="${position}"]`).value : form.querySelector(`[data-history-check="${position}"]`).checked;
      const reps = field.kind === 'weight' ? form.querySelector(`[data-history-reps="${position}"]`).value : '';
      if (value === field.value && reps === field.reps) return;
      const change = { movementId: field.movementId, index: field.index, value };
      if (field.kind === 'weight' && (reps !== field.reps || (!field.hasRecord && value.trim() !== '' && reps !== ''))) {
        change.reps = reps;
        change.repsSource = !field.hasRecord && !field.hasDraft && field.value === '' && reps === field.reps && Number(reps) === field.planReps ? 'plan' : 'edited';
      }
      changes.sets.push(change);
    });
    const notes = $('#session-edit-notes').value;
    const duration = Number($('#session-edit-hours').value) * 60 + Number($('#session-edit-minutes').value);
    if (!Number.isInteger(duration) || duration < 1 || duration > 1440) {
      const hoursInput = $('#session-edit-hours');
      if (hoursInput.closest('details')) hoursInput.closest('details').open = true;
      hoursInput.focus();
      throw new Error('Introduce una duración entre 1 minuto y 24 horas.');
    }
    if (notes !== (original.notes || '')) changes.notes = notes;
    if (duration !== totalMinutes) changes.durationMinutes = duration;
    return correctSessionDetails(current, changes);
  }, back);
}

async function openHistoryWeightEditor(id, movement, index, onSaved) {
  const token = sheetToken;
  let original;
  try {
    original = await sessionForCorrection(id);
    correctSessionWeight(original, movement.id, index, original.entries?.[movement.id]?.[index]);
  } catch (error) {
    console.error('No se pudo abrir la corrección de peso.', error);
    toast(error.message || 'No se pudo leer el entrenamiento. Intenta de nuevo.');
    return;
  }
  if (token !== sheetToken) return;
  const value = original.entries[movement.id][index];
  const originalMovement = original.routineSnapshot?.blocks.flatMap(block => block.movements).find(item => item.id === movement.id) || movement;
  openSheet(`<span class="eyebrow">Corregir una serie</span><h2>${esc(originalMovement.name)}</h2><p class="training-caption">${fmtDate(original.startedAt, { day: 'numeric', month: 'long', year: 'numeric' })} · Serie ${index + 1}</p><form id="history-weight-form" novalidate>
    <div class="weight-before"><span>Peso anterior</span><b>${esc(value)}</b></div>
    <label class="weight-correction-field" for="history-weight"><span>Peso correcto</span><input id="history-weight" type="text" inputmode="decimal" enterkeyhint="done" autocomplete="off" required value="${esc(value)}" aria-describedby="history-weight-help history-weight-error"></label>
    <p class="training-caption" id="history-weight-help">Usa el número de tu equipo. Solo cambia este peso; conservamos fecha, reps y el resto del entrenamiento.</p>
    <p class="correction-error" id="history-weight-error" role="alert"></p>
    <div class="sheet-form-actions"><button class="btn btn-primary" type="submit">Guardar peso</button><button class="btn btn-ghost" id="history-weight-cancel" type="button">Cancelar</button></div></form>`);
  $('#history-weight-cancel').onclick = onSaved;
  bindSessionCorrection($('#history-weight-form'), original, current => correctSessionWeight(current, movement.id, index, $('#history-weight').value), onSaved);
}

async function openDurationEditor(session, onSaved, fromAutoFinish = false) {
  const token = sheetToken;
  let original;
  try {
    original = await sessionForCorrection(session.id);
  } catch (error) {
    console.error('No se pudo abrir la corrección de duración.', error);
    toast(error.message || 'No se pudo leer el entrenamiento. Intenta de nuevo.');
    return;
  }
  if (token !== sheetToken) return;
  const estimate = fromAutoFinish && original.entries._autoFinish && sessionProgress(original).done ? suggestedDuration(original) : null;
  const totalMinutes = estimate ?? Math.min(1440, Math.max(1, Math.round(sessionDuration(original) / 60000)));
  openSheet(`<h2>Duración del entrenamiento</h2><form id="duration-form" novalidate><div class="result-fields"><div class="field"><label for="duration-hours">Horas</label><input id="duration-hours" type="number" inputmode="numeric" min="0" max="24" step="1" placeholder="0" value="${Math.floor(totalMinutes / 60)}"></div><div class="field"><label for="duration-minutes">Minutos</label><input id="duration-minutes" type="number" inputmode="numeric" min="0" max="59" step="1" placeholder="0" value="${totalMinutes % 60}"></div></div><p id="duration-error" role="alert"></p><div class="sheet-form-actions"><button class="btn btn-primary" type="submit">Guardar duración</button><button class="btn btn-ghost" id="duration-cancel" type="button">Cancelar</button></div></form>`);
  $('#duration-cancel').onclick = fromAutoFinish ? () => showAutoFinishReview(original) : onSaved;
  bindSessionCorrection($('#duration-form'), original, current => {
    const hoursInput = $('#duration-hours'), minutesInput = $('#duration-minutes');
    const hours = Number(hoursInput.value), remainder = Number(minutesInput.value);
    const minutes = hours * 60 + remainder;
    if (!hoursInput.validity.valid || !minutesInput.validity.valid || !Number.isInteger(hours) || !Number.isInteger(remainder) || minutes < 1 || minutes > 1440) {
      throw new Error('Introduce una duración entre 1 minuto y 24 horas.');
    }
    const entries = { ...current.entries, _durationMinutes: minutes };
    if (fromAutoFinish) entries._autoFinish = { ...entries._autoFinish, reviewedAt: Date.now() };
    return { ...current, entries };
  }, updated => {
    Object.assign(session, updated);
    onSaved();
  });
}

function personalRecordsHtml(session) {
  const records = sessionPersonalRecords(session, state.sessions);
  if (!records.length) return '';
  return `<section class="session-records"><span class="eyebrow">PR de esta sesión · ${records.length}</span><h3>Marcas que superaste</h3>${records.map(record => `<button class="record-highlight" data-record-movement="${esc(record.movementId)}" data-record-session="${esc(session.id)}"><span><strong>${esc(record.name)}</strong><small>${record.reps} reps · serie ${record.index + 1}${record.label !== 'Habitual' ? ` · ${esc(record.label)}` : ''}</small></span><span><b>${record.load}</b><small>Antes: ${record.previous}</small></span></button>`).join('')}<p class="training-caption">Mismas reps y contexto registrado. Se recalcula si corriges o eliminas sesiones.</p></section>`;
}

function bindRecordLinks() {
  $$('[data-record-movement]').forEach(button => {
    button.onclick = () => openMovementHistory(button.dataset.recordMovement, button.dataset.recordSession);
  });
}

function showWorkoutSummary(session, newlyUnlocked = [], celebrate = true) {
  const day = sessionDay(session);
  const progress = sessionProgress(session);
  const previous = state.sessions.filter(item => item.id !== session.id && item.finishedAt && item.routineSnapshot && item.startedAt < session.startedAt && item.dayId === session.dayId && JSON.stringify(item.routineSnapshot) === JSON.stringify(day)).sort((first, second) => second.startedAt - first.startedAt)[0];
  const change = previous ? progress.pct - sessionProgress(previous).pct : null;
  const completedBlocks = day.blocks.filter(block => block.movements.every(movement => (session.entries[movement.id] || []).slice(0, block.sets).filter(recordedSet).length === block.sets)).length;
  openSheet(`<span class="eyebrow">Sesión finalizada</span><h2>${esc(day.title)}</h2>
    ${newlyUnlocked.length ? `<section class="trophy-celebration${celebrate ? ' celebrating' : ''}" role="status"><div class="trophy-confetti" aria-hidden="true">${Array.from({ length: 12 }, (_, index) => `<i style="--piece:${index}"></i>`).join('')}</div><img class="trophy-icon celebration-emblem" src="icons/trophy.svg" alt="" width="56" height="56"><span class="eyebrow">${newlyUnlocked.length === 1 ? 'Trofeo desbloqueado' : `${newlyUnlocked.length} trofeos desbloqueados`}</span><h3>${esc(newlyUnlocked[0].title)}</h3>${newlyUnlocked.length > 1 ? `<p>${newlyUnlocked.slice(1, 3).map(badge => esc(badge.title)).join(' · ')}</p>` : ''}${newlyUnlocked.length > 3 ? `<details><summary>Ver los otros ${newlyUnlocked.length - 3} trofeos</summary><p>${newlyUnlocked.slice(3).map(badge => esc(badge.title)).join(' · ')}</p></details>` : ''}</section>` : ''}
    <div class="session-score"><div><span>Progress score</span><strong>${progress.pct}<small>/100</small></strong></div><div class="score-context"><b>${progress.pct === 100 ? 'Plan completado' : 'Trabajo registrado'}</b><span>${progress.done} de ${progress.total} series</span>${change !== null ? `<small>${change > 0 ? '+' : ''}${change} puntos vs. sesión anterior</small>` : ''}</div></div>
    <div class="summary-grid"><div><b>${progress.done}</b><span>Series</span></div><div><b>${completedBlocks}/${day.blocks.length}</b><span>Bloques</span></div><div><b>${Math.round(sessionDuration(session) / 60000)}</b><span>Minutos</span></div></div>
    <p class="training-caption" id="summary-save-status" role="status">Guardado en este dispositivo.</p>
    ${personalRecordsHtml(session)}
    <button class="btn btn-ghost duration-edit" id="summary-duration">Editar duración</button>
    ${trainingUI.repChangesHtml([session])}
    <button class="btn btn-primary" id="sheet-ok">Listo</button><button class="btn btn-ghost" id="summary-achievements">Ver logros</button><button class="btn btn-ghost" id="summary-progress">Balance de la semana</button>`);
  $('#summary-duration').onclick = () => openDurationEditor(session, () => showWorkoutSummary(session, newlyUnlocked, false));
  bindRecordLinks();
  updateSaveStatus();
  $('#summary-achievements').onclick = openAchievements;
  $('#summary-progress').onclick = () => trainingUI.openProgress('week', session.startedAt);
  $('#sheet-ok').onclick = () => { closeSheet(); checkBackupReminder(); };
}

async function finishWorkout() {
  if (!state.session || state.session.finishedAt || state.session.id === discardingSessionId || autoFinishBusy) return;
  const s = state.session;
  const before = new Set(achievementState().badges.filter(badge => badge.unlocked).map(badge => badge.id));
  $('#btn-finish').disabled = true;
  s.finishedAt = Date.now();
  try {
    await saveSession(true);
  } catch (error) {
    s.finishedAt = null;
    toast(error.name === 'SessionConflictError' ? error.message : 'No se pudo finalizar. Tus series siguen abiertas; intenta de nuevo.');
    return;
  } finally {
    $('#btn-finish').disabled = false;
  }
  hideRest();
  state.session = null;
  scheduleAutoFinish();
  setView('home');
  renderHome();
  renderHistory();
  showWorkoutSummary(s, achievementState().badges.filter(badge => badge.unlocked && !before.has(badge.id)));
  sync.syncQuietly();
}

/* ---------- Hojas modales ---------- */

let sheetToken = 0;
let sheetDismiss = null;
let sheetFocus = null;
let sheetBusy = false;

function openSheet(html) {
  sheetToken++;
  const replacing = $('#sheet-backdrop').classList.contains('show');
  const previousHeight = $('#sheet').getBoundingClientRect().height;
  if (!$('#sheet-backdrop').classList.contains('show')) sheetFocus = document.activeElement;
  $('#sheet').innerHTML = html;
  $('#sheet .grabber')?.remove();
  const toolbar = document.createElement('div');
  toolbar.className = 'sheet-toolbar';
  toolbar.innerHTML = '<span class="grabber" aria-hidden="true"></span><button class="icon-btn sheet-dismiss" aria-label="Cerrar ventana" title="Cerrar"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m6 6 12 12M6 18 18 6"/></svg></button>';
  $('#sheet').prepend(toolbar);
  toolbar.querySelector('button').onclick = () => closeSheet();
  $('#sheet').scrollTop = 0;
  const heading = $('#sheet h2');
  if (heading) heading.id = 'sheet-title';
  const backdrop = $('#sheet-backdrop');
  backdrop.inert = false;
  backdrop.classList.add('show');
  $('#app').inert = true;
  $('#tabbar').inert = true;
  $('#rest-timer').inert = true;
  document.body.classList.add('sheet-open');
  $('#sheet').focus({ preventScroll: true });
  if (replacing) {
    const sheet = $('#sheet');
    sheet.style.height = `${previousHeight}px`;
    resizeContent(sheet, () => { sheet.style.height = ''; });
  }
}

function closeSheet(accepted = false) {
  if (sheetBusy) return;
  const editor = $('#history-session-form');
  if (editor?.dataset.dirty === 'true' && accepted !== true) {
    confirmSheet({ title: 'Descartar cambios', body: 'La sesión guardada todavía no cambió.', confirm: 'Descartar', cancel: 'Seguir editando', danger: true })
      .then(discard => { if (discard) editor._onDiscard?.(); });
    return;
  }
  const backdrop = $('#sheet-backdrop');
  if (!backdrop.classList.contains('show')) return;
  // Soltar el foco antes de ocultar: si no, queda atrapado en contenido invisible.
  if (backdrop.contains(document.activeElement)) document.activeElement.blur();
  backdrop.classList.remove('show');
  backdrop.inert = true;
  $('#app').inert = false;
  $('#tabbar').inert = false;
  $('#rest-timer').inert = !$('#rest-timer').classList.contains('show');
  document.body.classList.remove('sheet-open');
  if (sheetFocus?.isConnected) sheetFocus.focus({ preventScroll: true });
  // Se vacía al terminar la animación: si no, los botones siguen en el DOM fuera de pantalla.
  const token = ++sheetToken;
  const closingAnimations = $('#sheet').getAnimations();
  Promise.allSettled(closingAnimations.map(animation => animation.finished)).then(() => {
    if (token === sheetToken) $('#sheet').replaceChildren();
  });
  const dismiss = sheetDismiss;
  sheetDismiss = null;
  dismiss?.(accepted === true);
}

function confirmSheet({ title, body, confirm, cancel, danger }) {
  const previous = $('#sheet-backdrop').classList.contains('show') ? [...$('#sheet').childNodes] : null;
  const previousScroll = $('#sheet').scrollTop;
  return new Promise(resolve => {
    openSheet(`
      <div class="grabber"></div>
      <h2>${esc(title)}</h2>
      <p>${esc(body)}</p>
      <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="cf-yes">${esc(confirm)}</button>
      <button class="btn btn-ghost" id="cf-no">${esc(cancel)}</button>
    `);
    sheetDismiss = accepted => {
      if (!accepted && previous) {
        openSheet('');
        $('#sheet').replaceChildren(...previous);
        $('#sheet').scrollTop = previousScroll;
      }
      resolve(accepted);
    };
    $('#cf-yes').onclick = () => closeSheet(true);
    $('#cf-no').onclick = () => closeSheet();
  });
}

/* ============================== Respaldo ============================== */

async function buildBackup() {
  const personalProfile = await db.getMeta('personalProfile');
  return {
    app: 'gymtrack',
    version: 5,
    exportedAt: new Date().toISOString(),
    profile: state.profile.name,
    sessions: state.session ? [...state.sessions.filter(session => session.id !== state.session.id), structuredClone(state.session)] : state.sessions,
    measures: state.measures,
    routines: await db.allRoutines(),
    exercises: await db.allExercises(),
    exerciseRatings: validateExerciseRatings(await db.getMeta('exerciseRatings')),
    preferences: trainingPreferences(await db.getMeta('trainingPreferences')),
    ...(personalProfile ? { personalProfile } : {})
  };
}

async function exportBackup() {
  try {
    const data = JSON.stringify(await buildBackup(), null, 2);
    const stamp = new Date().toISOString().slice(0, 10);
    const filename = `reawaken-respaldo-${stamp}.json`;
    const file = new File([data], filename, { type: 'application/json' });
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: 'Respaldo REAWAKEN' });
    } else {
      const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    }
    await db.setMeta('lastBackup', Date.now());
    renderSettings();
    toast('Respaldo generado');
  } catch (err) {
    if (err?.name !== 'AbortError') {
      console.error('No se pudo exportar el respaldo.', err);
      toast('No se pudo exportar. Tus registros siguen aquí; vuelve a intentarlo.');
    }
  }
}

let importingBackup = false;
function chooseBackupRoutine(candidates) {
  return new Promise(resolve => {
    let selected = null;
    openSheet(`<h2>Una rutina activa</h2><p>Al fusionar el respaldo quedarían varias activas. Elige cuál usar; todas las demás se conservan guardadas junto con tu historial.</p><form id="backup-routine-form"><div class="field"><label for="backup-active-routine">Rutina que quedará activa</label><select id="backup-active-routine" required><option value="">Elige una rutina</option>${candidates.map(record => `<option value="${esc(record.id)}">${esc(record.name || 'Rutina sin nombre')}</option>`).join('')}</select></div><div class="sheet-form-actions"><button class="btn btn-primary" type="submit">Continuar</button><button class="btn btn-ghost" id="backup-choice-cancel" type="button">Cancelar</button></div></form>`);
    sheetDismiss = () => resolve(selected);
    $('#backup-choice-cancel').onclick = () => closeSheet();
    $('#backup-routine-form').onsubmit = event => {
      event.preventDefault();
      selected = $('#backup-active-routine').value;
      closeSheet(true);
    };
  });
}

async function importBackup(file) {
  if (importingBackup) return toast('Ya hay una importación en curso.');
  const editing = () => state.session || state.edDirty || state.draft;
  if (editing()) return toast('Termina la sesión o guarda los cambios del editor antes de importar.');
  importingBackup = true;
  let committed = false;
  try {
    let parsed;
    try { parsed = JSON.parse(await file.text()); }
    catch { return toast('Archivo no válido. No se importó nada.'); }
    const prepared = prepareBackup(parsed);
    const [expectedRoutines, sessions, measures, exercises, preferences, personalProfile, exerciseRatings] = await Promise.all([
      db.allRoutines(), db.allSessions(), db.allMeasures(), db.allExercises(), db.getMeta('trainingPreferences'), db.getMeta('personalProfile'), db.getMeta('exerciseRatings')
    ]);
    const expectedState = { sessions, measures, exercises, preferences, personalProfile, exerciseRatings };
    const candidates = backupActiveRoutines(expectedRoutines, prepared.routines);
    const activeRoutineId = candidates.length > 1 ? await chooseBackupRoutine(candidates) : null;
    if (candidates.length > 1 && !activeRoutineId) return;
    const ok = await confirmSheet({
      title: 'Importar respaldo',
      body: `Se fusionarán ${prepared.sessions.length} sesiones, ${prepared.measures.length} mediciones, ${prepared.routines.length} rutinas y ${prepared.exercises.length} ejercicios. Los registros con el mismo ID se sobrescriben; los demás se conservan.${prepared.personalProfile ? ' También se restaurará el perfil y se aplicará a tu rutina activa sin cambiar sus ejercicios.' : ''}${prepared.preferences ? ' Se restaurarán las preferencias de entrenamiento incluidas.' : ''}${prepared.exerciseRatings ? ' Las calificaciones incluidas reemplazarán las de esos mismos ejercicios; las demás se conservan.' : ''} No se importan credenciales.`,
      confirm: 'Importar',
      cancel: 'Cancelar'
    });
    if (!ok) return;
    if (editing()) return toast('Termina la sesión o guarda los cambios del editor antes de importar.');
    await db.restoreBackup(prepared, { activeRoutineId, expectedRoutines, expectedState });
    committed = true;
    await loadAll();
    await loadRoutine();
    await loadTrainingPreferences();
    renderHome(); renderBody(); renderHistory();
    await renderSettings();
    toast('Respaldo importado');
    scheduleAccountBackup();
  } catch (error) {
    toast(committed ? 'El respaldo se guardó, pero no se pudo actualizar la pantalla. Vuelve a abrir la app.' :
      `No se importó nada. ${error?.message || 'Revisa el almacenamiento e inténtalo de nuevo.'}`);
  } finally {
    importingBackup = false;
  }
}

async function checkBackupReminder() {
  const finished = state.sessions.filter(s => Number.isFinite(s.finishedAt));
  if (finished.length < 3) return;
  const [lastBackup, lastReminder] = await Promise.all([
    db.getMeta('lastBackup'), db.getMeta('lastBackupReminder')
  ]);
  const baseline = Math.max(Number(lastBackup) || 0, Number(lastReminder) || 0,
    Math.min(...finished.map(session => session.finishedAt)));
  const now = Date.now();
  if (now - baseline < 90 * 86400000) return;
  await db.setMeta('lastBackupReminder', now);
  toast('Respaldo pendiente', { label: 'Respaldar', fn: exportBackup }, 10000, true);
}

/* ---------- Sincronización ---------- */

async function renderSync() {
  const st = sync.status();
  const slot = $('#sync-slot');
  const last = await db.getMeta('lastAccountBackup');

  if (!st.configured || (st.defaultProject && !st.signedIn)) {
    slot.innerHTML = `<div class="list-card">
      <button class="list-row" id="btn-sync-setup">
        <div class="lr-icon" style="background:color-mix(in srgb, #0A84FF 22%, transparent);color:#0A84FF">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 01-9 9 9 9 0 01-7.6-4.2M3 12a9 9 0 019-9 9 9 0 017.6 4.2"/><path d="M21 3v5h-5M3 21v-5h5"/></svg>
        </div>
        <div class="lr-body"><strong>Iniciar sesión</strong><small>Recupera tus entrenamientos y rutinas</small></div>
        <svg class="chev" width="8" height="14" viewBox="0 0 8 14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M1 1l6 6-6 6"/></svg>
      </button>
    </div>`;
    $('#btn-sync-setup').onclick = () => openSyncLogin(true);
    return;
  }

  if (!st.signedIn) {
    slot.innerHTML = `<div class="list-card">
      <button class="list-row" id="btn-sync-login">
        <div class="lr-icon" style="background:color-mix(in srgb, #FF9F0A 22%, transparent);color:#FF9F0A">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h4a2 2 0 012 2v14a2 2 0 01-2 2h-4M10 17l5-5-5-5M15 12H3"/></svg>
        </div>
        <div class="lr-body"><strong>Iniciar sesión</strong><small>Supabase conectado, falta tu cuenta</small></div>
        <svg class="chev" width="8" height="14" viewBox="0 0 8 14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M1 1l6 6-6 6"/></svg>
      </button>
      <button class="list-row" id="btn-sync-forget">
        <div class="lr-body"><strong>Desconectar Supabase</strong><small>Olvidar la URL y la clave</small></div>
      </button>
    </div>`;
    $('#btn-sync-login').onclick = openSyncLogin;
    $('#btn-sync-forget').onclick = forgetSync;
    return;
  }

  slot.innerHTML = `<div class="list-card">
    <button class="list-row" id="btn-sync-now" ${st.syncing ? 'disabled' : ''}>
      <div class="lr-icon" style="background:color-mix(in srgb, #30D158 22%, transparent);color:#30D158">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 01-9 9 9 9 0 01-7.6-4.2M3 12a9 9 0 019-9 9 9 0 017.6 4.2"/><path d="M21 3v5h-5M3 21v-5h5"/></svg>
      </div>
      <div class="lr-body"><strong>${st.syncing ? 'Sincronizando…' : 'Sincronizar ahora'}</strong><small>${!st.online ? 'Sin conexión · pendiente' : state.session ? 'Respaldo al terminar la sesión' : last ? `Último respaldo: ${fmtDate(last, { day: 'numeric', month: 'short' })} ${new Date(last).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })}` : 'Primer respaldo pendiente'}</small></div>
      <svg class="chev" width="8" height="14" viewBox="0 0 8 14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M1 1l6 6-6 6"/></svg>
    </button>
    <div class="list-row">
      <div class="lr-body"><strong>Sesión</strong><small>${esc(st.email || '')}</small></div>
    </div>
    <button class="list-row" id="btn-sync-logout">
      <div class="lr-body"><strong style="color:#FF453A">Cerrar sesión</strong><small>Los datos locales se quedan en el teléfono</small></div>
    </button>
  </div>`;

  if (st.error) slot.insertAdjacentHTML('beforeend', `<div class="notice warn" role="status">${esc(st.error)}. Los datos locales se conservan.</div>`);
  $('#btn-sync-now').onclick = async () => {
    toast('Sincronizando…');
    try {
      const r = await sync.syncAll();
      await reloadSyncedData();
      renderHome(); renderBody(); renderHistory(); renderSettings();
      toast(`Listo · ${r.pulled} bajadas, ${r.pushed} subidas`);
    } catch (e) {
      toast(e.message);
    }
  };
  $('#btn-sync-logout').onclick = async () => {
    await sync.signOut();
    renderSettings();
    toast('Sesión cerrada');
  };
}

function openSyncSetup() {
  openSheet(`
    <div class="grabber"></div>
    <h2>Conectar Supabase</h2>
    <p>En tu proyecto existente: <b>Project Settings → Data API</b> para la URL y <b>API Keys</b> para la clave pública. Si lo compartes con otra app, revisa primero sus tablas y permisos; no ejecutes el esquema completo para conectar un dispositivo.</p>
    <div class="field" style="margin-bottom:10px">
      <label for="sb-url">Project URL</label>
      <input id="sb-url" placeholder="https://xxxxx.supabase.co" autocapitalize="off" autocorrect="off" spellcheck="false" style="font-size:16px" />
    </div>
    <div class="field" style="margin-bottom:16px">
      <label for="sb-key">Publishable key</label>
      <input id="sb-key" placeholder="sb_publishable_…" autocapitalize="off" autocorrect="off" spellcheck="false" style="font-size:16px" />
    </div>
    <button class="btn btn-primary" id="sb-save">Guardar</button>
    <button class="btn btn-ghost" id="sb-cancel">Cancelar</button>
  `);
  $('#sb-cancel').onclick = closeSheet;
  $('#sb-save').onclick = async () => {
    try {
      await sync.saveConfig($('#sb-url').value, $('#sb-key').value);
      closeSheet();
      renderSettings();
      openSyncLogin();
    } catch (e) {
      toast(e.message);
    }
  };
}

function openSyncLogin(defaultProject = false) {
  openSheet(`
    <div class="grabber"></div>
    <h2>Tu cuenta</h2>
    <p>Usa el mismo correo en todos tus dispositivos para que compartan los datos.</p>
    <div class="field" style="margin-bottom:10px">
      <label for="sb-email">Correo</label>
      <input id="sb-email" type="email" autocomplete="username" autocapitalize="off" autocorrect="off" spellcheck="false" style="font-size:16px" />
    </div>
    <div class="field" style="margin-bottom:16px">
      <label for="sb-pass">Contraseña</label>
      <input id="sb-pass" type="password" autocomplete="current-password" style="font-size:16px" />
    </div>
    <button class="btn btn-primary" id="sb-login">Entrar</button>
    <button class="btn btn-ghost" id="sb-signup">Crear cuenta</button>
    ${defaultProject === true ? '<button class="btn btn-ghost" id="sb-other">Usar otro proyecto</button>' : ''}
    <button class="btn btn-ghost" id="sb-cancel2">Cancelar</button>
  `);
  if ($('#sb-other')) $('#sb-other').onclick = openSyncSetup;
  $('#sb-cancel2').onclick = closeSheet;

  const run = async (fn, okMsg) => {
    const email = $('#sb-email').value.trim();
    const pass = $('#sb-pass').value;
    if (!email || !pass) return toast('Falta correo o contraseña');
    try {
      await fn(email, pass);
      closeSheet();
      renderSettings();
      toast(okMsg);
      if (sync.status().signedIn) {
        const r = await sync.syncAll();
        await reloadSyncedData();
        renderHome(); renderBody(); renderHistory();
        await renderSettings();
        toast(`Sincronizado · ${r.pulled} bajadas, ${r.pushed} subidas`);
      }
    } catch (e) {
      toast(e.message);
    }
  };

  $('#sb-login').onclick = () => run(sync.signIn, 'Sesión iniciada');
  $('#sb-signup').onclick = () => run(sync.signUp, 'Cuenta creada');
}

async function forgetSync() {
  const ok = await confirmSheet({
    title: 'Desconectar Supabase',
    body: 'Se olvidan la URL, la clave y tu sesión. Los datos locales no se tocan.',
    confirm: 'Desconectar', cancel: 'Cancelar', danger: true
  });
  if (!ok) return;
  await sync.forgetConfig();
  renderSettings();
}

/* ---------- Ajustes ---------- */

function renderInBodyReminder() {
  const hasUserData = state.profile.name.trim() || state.routines.length || state.sessions.length || state.measures.length;
  if (!hasUserData) {
    $('#inbody-reminder').innerHTML = '';
    $('#inbody-schedule').textContent = 'Disponible después de configurar tu perfil';
    renderHomeNotices();
    return;
  }
  const reminder = monthlyInBody(state.measures);
  $('#inbody-reminder').innerHTML = reminder.due ? `<button class="home-notice-action due" id="btn-inbody-reminder" aria-label="Nuevo InBody · ${esc(fmtDate(reminder.next, { month: 'long' }))}, pendiente"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 20v-6M12 20V5M18 20v-9"/></svg><strong>InBody · ${esc(fmtDate(reminder.next, { month: 'long' }))}</strong></button>` : '';
  if ($('#btn-inbody-reminder')) $('#btn-inbody-reminder').onclick = openNewMeasure;
  $('#inbody-schedule').textContent = reminder.due ? 'Cada día 1 · Pendiente este mes' : `Este mes registrado · Próximo: ${fmtDate(reminder.next, { day: 'numeric', month: 'long' })}`;
  renderHomeNotices();
}

async function openProfile(focusDate = false) {
  const token = sheetToken;
  try {
    await loadRoutine();
  } catch (error) {
    console.error('No se pudo leer el perfil.', error);
    toast('No se pudo leer el perfil. Tus datos se conservan; vuelve a intentar.');
    return;
  }
  if (token !== sheetToken) return;
  const profile = state.profile;
  const routineId = state.routineRevisions.has(state.activeRoutineId) ? state.activeRoutineId : null;
  const expectedRoutine = state.routineRevisions.get(routineId) || null;
  const expectedProfile = structuredClone(state.personalProfile);
  openSheet(`<h2>Editar perfil</h2>${!routineId ? '<p class="training-caption">Sin rutina activa, el perfil se guarda aquí y en tu respaldo. No crearemos un plan ni cambiaremos tus rutinas.</p>' : ''}<form id="profile-form">
    <div class="field-grid profile-fields">
      <div class="field profile-wide"><label for="profile-name">Nombre</label><input id="profile-name" autocomplete="name" maxlength="80" required value="${esc(profile.name)}"></div>
      <div class="field"><label for="profile-sport">Deporte</label><input id="profile-sport" maxlength="60" value="${esc(profile.sport)}"></div>
      <div class="field"><label for="profile-coach">Entrenador</label><input id="profile-coach" maxlength="80" value="${esc(profile.coach)}"></div>
      <div class="field profile-wide"><label for="profile-date">Cambio de rutina</label><input id="profile-date" type="date" min="1900-01-01" max="2100-12-31" value="${profile.routineChangeDate}"></div>
    </div><p id="profile-error" class="profile-error" role="alert"></p>
    <div class="sheet-form-actions"><button type="submit" class="btn btn-primary" id="profile-save">Guardar</button><button type="button" class="btn btn-ghost" id="profile-cancel">Cancelar</button></div>
  </form>`);
  $('#profile-cancel').onclick = closeSheet;
  const form = $('#profile-form');
  const errorLabel = $('#profile-error');
  let saving = false;
  form.onsubmit = async event => {
    event.preventDefault();
    if (saving) return;
    const values = { name: $('#profile-name').value.trim(), sport: $('#profile-sport').value.trim(), coach: $('#profile-coach').value.trim(), daysPerWeek: profile.daysPerWeek, routineChangeDate: $('#profile-date').value };
    if (!values.name || (values.routineChangeDate && !validProfileDate(values.routineChangeDate))) {
      errorLabel.textContent = 'Revisa el nombre y la fecha.';
      return;
    }
    saving = sheetBusy = true;
    const restoreControls = freezeControls([...form.querySelectorAll('button, input'), $('#sheet .sheet-dismiss')]);
    let committed = false;
    try {
      await db.savePersonalProfile(values, { routineId, expectedRoutine, expectedProfile });
      committed = true;
      await loadRoutine();
      sheetBusy = false;
      if ($('#profile-form') === form) closeSheet();
      renderHome(); renderBody(); renderSettings();
      toast('Perfil guardado');
      sync.syncQuietly();
    } catch (error) {
      console.error('No se pudo guardar el perfil personal.', error);
      errorLabel.textContent = committed ? 'El perfil se guardó, pero no se pudo actualizar la pantalla. Vuelve a abrir la app.' : error.message || 'No se pudo guardar el perfil';
    } finally {
      saving = sheetBusy = false;
      restoreControls();
    }
  };
  if (focusDate) $('#profile-date').focus();
}

let ratingTimer;
let ratingVersion = 0;
function scheduleRatingSync() {
  ratingVersion++;
  clearTimeout(ratingTimer);
  const label = $('#rating-sync');
  if (label) label.textContent = sync.status().signedIn ? 'Pendiente de sincronizar' : 'Guardado en este dispositivo';
  if (sync.status().signedIn) ratingTimer = setTimeout(refreshRatings, 700);
}

async function refreshRatings() {
  const version = ratingVersion;
  const label = $('#rating-sync');
  try {
    const ratings = await sync.syncRatings();
    if (!ratings || version !== ratingVersion) return;
    if (Object.keys(ratings).length !== Object.keys(state.exerciseRatings).length ||
        Object.keys(ratings).some(key => ratings[key] !== state.exerciseRatings[key])) {
      state.exerciseRatings = ratings;
      $('#rating-round')?.dispatchEvent(new Event('ratingsupdated'));
    } else state.exerciseRatings = ratings;
    if (label) label.textContent = 'Sincronizado';
  } catch (error) {
    if (label && label.isConnected) label.textContent = error.message || 'Pendiente de sincronizar';
    else console.warn('Valoraciones pendientes.', error);
  }
}

async function reloadSyncedData() {
  if (state.session || state.draft || state.startingSession) return;
  await loadAll({ preserveSession: true });
  await loadRoutine();
  await loadTrainingPreferences();
  state.multimediaAudio = (await db.getMeta('multimediaAudio')) === true;
  const revision = themeRevision;
  await themeQueue;
  const theme = (await db.getMeta('theme')) || 'auto';
  if (revision === themeRevision) {
    confirmedTheme = theme;
    applyTheme(theme);
  }
}

let backupTimer;
function scheduleAccountBackup() {
  clearTimeout(backupTimer);
  if (sync.status().signedIn) backupTimer = setTimeout(backupAndRefresh, 500);
}

async function backupAndRefresh() {
  if (state.session || state.startingSession) return;
  const result = await sync.syncQuietly();
  if (!result || state.session || state.draft || state.startingSession) return;
  await reloadSyncedData();
  renderHome({ preserveQuick: true });
  if (state.view === 'settings') await renderSettings();
  if (state.view === 'history') renderHistory();
  if (state.view === 'body') renderBody();
}

async function loadTrainingPreferences() {
  const preferences = trainingPreferences(await db.getMeta('trainingPreferences'));
  state.exerciseRatings = validateExerciseRatings(await db.getMeta('exerciseRatings'));
  const repertoire = await db.getMeta('repertoireLists');
  try { state.repertoires = repertoire ? repertoireLists(repertoire) : []; }
  catch { state.repertoires = []; toast('No se pudieron leer las listas locales. Vuelve a importarlas.'); }
  state.restSeconds = preferences.restSeconds;
  state.keepScreenAwake = preferences.keepScreenAwake;
  state.muscleSuggestions = preferences.muscleSuggestions;
  state.autoFinishMinutes = preferences.autoFinishMinutes;
  screenWakeLock.update();
}

function wakeLockDescription() {
  if (!navigator.wakeLock) return 'Este navegador no permite mantener la pantalla activa.';
  if (state.wakeLockStatus === 'active') return 'Pantalla activa mientras entrenas en esta vista.';
  if (state.wakeLockStatus === 'requesting') return 'Solicitando permiso al navegador…';
  if (state.wakeLockStatus === 'unavailable') return 'El navegador no lo permitió ahora. El entrenamiento sigue guardado.';
  return 'Opcional durante el entrenamiento. El sistema puede liberarla; no funciona con la app en segundo plano.';
}

function trainingPreferencesSummary() {
  const limit = state.autoFinishMinutes;
  const duration = limit % 60 ? fmtDuration(limit * 60000) : `${limit / 60} h`;
  return `${state.restSeconds} s por defecto · Cierre automático: ${limit ? duration : 'desactivado'}${state.keepScreenAwake ? ' · Pantalla activa solicitada' : ''}`;
}

function openTrainingPreferences() {
  const finishLimits = [[0, 'Desactivado'], [60, '1 h'], [75, '1 h 15 min'], [90, '1 h 30 min'], [120, '2 h'], [150, '2 h 30 min'], [180, '3 h']];
  const customFinish = !finishLimits.some(([minutes]) => minutes === state.autoFinishMinutes);
  openSheet(`<span class="eyebrow">A tu manera</span><h2>Preferencias de entrenamiento</h2><form id="training-preferences-form" novalidate>
    <div class="field"><label for="auto-finish-limit">Cierre automático</label><select id="auto-finish-limit">${finishLimits.map(([minutes, label]) => `<option value="${minutes}" ${minutes === state.autoFinishMinutes ? 'selected' : ''}>${label}</option>`).join('')}<option value="custom" ${customFinish ? 'selected' : ''}>Personalizado</option></select></div>
    <div class="field" id="auto-finish-custom" ${customFinish ? '' : 'hidden'}><label for="auto-finish-minutes">Minutos (15–360)</label><input id="auto-finish-minutes" type="number" inputmode="numeric" min="15" max="360" step="1" required value="${state.autoFinishMinutes || 120}" ${customFinish ? '' : 'disabled'}></div>
    <p class="training-caption">Se aplica a partir de tu próxima sesión.</p>
    <p class="training-caption">El descanso del coach tiene prioridad. Esta preferencia se usa cuando el bloque no indica uno y no cambia un temporizador en curso.</p>
    <div class="seg" role="group" aria-label="Descansos habituales">${[30, 45, 60].map(value => `<button type="button" data-preferred-rest="${value}" aria-pressed="${state.restSeconds === value}" class="${state.restSeconds === value ? 'on' : ''}">${value} s</button>`).join('')}</div>
    <div class="field"><label for="preferred-rest">Personalizado · segundos (1–3600)</label><input id="preferred-rest" type="number" inputmode="numeric" min="1" max="3600" step="1" required value="${state.restSeconds}"></div>
    <label class="preference-check"><input id="keep-screen-awake" type="checkbox" ${state.keepScreenAwake ? 'checked' : ''} ${navigator.wakeLock ? '' : 'disabled'}><span>Mantener la pantalla despierta</span></label>
    <p id="wake-support" class="training-caption">${esc(wakeLockDescription())}</p>
    <label class="preference-check"><input id="muscle-suggestions" type="checkbox" ${state.muscleSuggestions ? 'checked' : ''}><span>Sugerencias del mapa corporal</span></label>
    <p class="training-caption">Con tu cuenta conectada, estos ajustes también se respaldan en Supabase.</p>
    <p id="preferences-error" class="correction-error" role="alert"></p><div class="sheet-form-actions"><button class="btn btn-primary" type="submit">Guardar preferencias</button><button class="btn btn-ghost" id="preferences-cancel" type="button">Cancelar</button></div></form>`);
  const form = $('#training-preferences-form');
  const input = $('#preferred-rest');
  $('#auto-finish-limit').onchange = () => {
    const custom = $('#auto-finish-limit').value === 'custom';
    $('#auto-finish-custom').hidden = !custom;
    $('#auto-finish-minutes').disabled = !custom;
    if (custom) $('#auto-finish-minutes').focus();
  };
  const updateSelection = () => $$('[data-preferred-rest]').forEach(button => {
    const selected = Number(input.value) === Number(button.dataset.preferredRest);
    button.classList.toggle('on', selected); button.setAttribute('aria-pressed', String(selected));
  });
  $$('[data-preferred-rest]').forEach(button => { button.onclick = () => { input.value = button.dataset.preferredRest; updateSelection(); }; });
  input.oninput = updateSelection;
  $('#preferences-cancel').onclick = () => closeSheet();
  let saving = false;
  form.onsubmit = async event => {
    event.preventDefault();
    if (saving) return;
    const errorLabel = $('#preferences-error');
    const controls = [...form.querySelectorAll('button, input, select'), $('#sheet .sheet-dismiss')];
    let restoreControls;
    try {
      const finishInput = $('#auto-finish-minutes');
      if ($('#auto-finish-limit').value === 'custom' && !finishInput.checkValidity()) { finishInput.reportValidity(); return; }
      const preferences = trainingPreferences({ restSeconds: Number(input.value), keepScreenAwake: $('#keep-screen-awake').checked,
        muscleSuggestions: $('#muscle-suggestions').checked,
        autoFinishMinutes: $('#auto-finish-limit').value === 'custom' ? finishInput.valueAsNumber : Number($('#auto-finish-limit').value) });
      saving = sheetBusy = true;
      restoreControls = freezeControls(controls);
      await db.setMeta('trainingPreferences', preferences);
      scheduleAccountBackup();
      state.restSeconds = preferences.restSeconds;
      state.keepScreenAwake = preferences.keepScreenAwake;
      state.muscleSuggestions = preferences.muscleSuggestions;
      state.autoFinishMinutes = preferences.autoFinishMinutes;
      screenWakeLock.update();
      sheetBusy = false;
      closeSheet();
      $('#training-preferences-summary').textContent = trainingPreferencesSummary();
      if (state.view === 'body' && state.statsTab === 'strength') renderStrength();
      toast('Preferencias guardadas · El temporizador en curso no cambió.');
    } catch (error) {
      console.error('No se pudieron guardar las preferencias.', error);
      errorLabel.textContent = error.message || 'No se pudo guardar. Vuelve a intentar.';
    } finally {
      saving = sheetBusy = false;
      restoreControls?.();
    }
  };
}

function openPersonalSetup() {
  const hasData = state.sessions.length || state.measures.length || state.exercises.length || state.routines.length || state.profile.name;
  openSheet(`<span class="eyebrow">Perfil y preferencias</span><h2>Configurar entrenamiento</h2><p>${hasData ? 'Tus rutinas e historial se conservan. Cambia únicamente lo que necesites.' : 'Empieza importando el plan de tu gym. El perfil y los descansos se pueden ajustar cuando quieras.'}</p>
    <div class="list-card"><button class="list-row" id="setup-profile"><span class="lr-body"><strong>Tu perfil</strong><small>${esc(state.profile.name || 'Opcional: nombre, deporte y entrenador')}</small></span><span aria-hidden="true">›</span></button>
    <button class="list-row" id="setup-preferences"><span class="lr-body"><strong>Preferencias de entrenamiento</strong><small>${state.restSeconds} s por defecto</small></span><span aria-hidden="true">›</span></button>
    <button class="list-row" id="setup-routines"><span class="lr-body"><strong>Mis rutinas</strong><small>${plural(state.routines.length, 'plan guardado', 'planes guardados')} · importar PDF o texto</small></span><span aria-hidden="true">›</span></button>
    <button class="list-row" id="setup-generate"><span class="lr-body"><strong>Crear rutina con mis ejercicios</strong><small>Usa los ejercicios de tus planes guardados</small></span><span aria-hidden="true">›</span></button>
    <button class="list-row" id="setup-restore"><span class="lr-body"><strong>Recuperar un respaldo</strong><small>Revisar antes de fusionar. No se vacía el dispositivo.</small></span><span aria-hidden="true">›</span></button></div>
    <button class="btn btn-primary" id="setup-done">Listo</button>`);
  $('#setup-profile').onclick = () => openProfile();
  $('#setup-preferences').onclick = openTrainingPreferences;
  $('#setup-routines').onclick = openRoutineCatalog;
  $('#setup-generate').onclick = () => openRoutineGenerator();
  $('#setup-restore').onclick = () => $('#file-input').click();
  $('#setup-done').onclick = () => closeSheet();
}

function exerciseSearchLink(name) {
  return `<a class="icon-btn exercise-search" href="${esc(imageSearchUrl(name))}" target="_blank" rel="noopener noreferrer" aria-label="Buscar imágenes de ${esc(name)} en Google" title="Buscar imágenes en Google"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/></svg></a>`;
}

async function openExerciseRatings(preferredRoutineId = null, onBack = closeSheet) {
  const token = sheetToken;
  let routines;
  try {
    const [records, ratings] = await Promise.all([db.allRoutines(), db.getMeta('exerciseRatings')]);
    if (sheetToken !== token) return;
    routines = [...records.filter(record => !record.deletedAt), ...state.repertoires];
    state.exerciseRatings = validateExerciseRatings(ratings);
  } catch (error) {
    toast(error.message || 'No se pudieron leer las calificaciones.');
    return;
  }
  const selectedRoutine = preferredRoutineId === 'catalog' || routines.some(record => record.id === preferredRoutineId) ? preferredRoutineId : routines[0]?.id || 'catalog';
  openSheet(`<div class="routine-catalog rating-room"><h2>Valoraciones</h2>
    <div class="library-tabs"><button id="rating-play" aria-pressed="true">Sin calificar</button><button id="rating-browse" aria-pressed="false">Lista</button></div>
    <div class="field"><label for="rating-routine">Rutina o lista</label><select id="rating-routine">${routines.map(record => `<option value="${esc(record.id)}" ${record.id === selectedRoutine ? 'selected' : ''}>${esc(record.name || 'Rutina guardada')}</option>`).join('')}<option value="catalog" ${selectedRoutine === 'catalog' ? 'selected' : ''}>Catálogo REAWAKEN</option></select></div>
    <section id="rating-round"></section><section id="rating-review" hidden>
    <div class="rating-filters"><label class="field"><span>Buscar ejercicio</span><input id="rating-search" type="search" placeholder="Nombre" autocomplete="off"></label><label class="field"><span>Mostrar</span><select id="rating-filter"><option value="all">Todos</option><option value="unrated">Sin calificar</option><option value="rated">Calificados</option></select></label></div>
    <p class="training-caption" id="rating-count"></p><div id="rating-list"></div></section>
    <div class="rating-footer"><button class="text-action" id="rating-sync">${sync.status().signedIn ? 'Sincronizar' : 'Guardado en este dispositivo'}</button>
    <button class="text-action" id="rating-reset">${ED_ICON.restore} Reiniciar calificaciones</button></div>
    <button class="btn btn-ghost" id="rating-back">Volver</button></div>`);
  $('#sheet .sheet-toolbar').prepend($('.rating-room h2'));
  const candidates = () => {
    const source = $('#rating-routine').value === 'catalog' ? EXERCISE_CATALOG : routines.find(record => record.id === $('#rating-routine').value)?.days?.flatMap(day => day.blocks.flatMap(block => block.movements)) || [];
    const unique = new Map();
    for (const exercise of source) {
      const key = exerciseRatingKey(exercise);
      if (!unique.has(key)) unique.set(key, { ...exercise, name: canonicalExerciseName(exercise.name), ratingSource: $('#rating-routine').value });
    }
    return [...unique.values()].sort((first, second) => first.name.localeCompare(second.name, 'es'));
  };
  const render = () => {
    const all = candidates();
    const query = normalizeExercise($('#rating-search').value);
    const filter = $('#rating-filter').value;
    const rows = all.filter(exercise => matchesLibraryExercise(exercise, query) &&
      (filter === 'all' || (filter === 'rated' ? exerciseRating(exercise, state.exerciseRatings) !== null : exerciseRating(exercise, state.exerciseRatings) === null)));
    $('#rating-count').textContent = `${all.filter(exercise => exerciseRating(exercise, state.exerciseRatings) !== null).length}/${all.length} calificados · ${rows.length} visibles`;
    $('#rating-list').innerHTML = rows.length ? rows.map((exercise, index) => {
      const rating = exerciseRating(exercise, state.exerciseRatings);
      return `<article class="exercise-rating-row" data-rating-row="${index}"><div class="rating-exercise-heading"><div class="rating-name"><strong>${esc(exercise.name)}</strong>${exerciseSearchLink(exercise.name)}</div><small>${esc(MUSCLE_GROUPS[exerciseFocus(exercise)] || 'Sin grupo asignado')}${exercise.equipment ? ` · ${esc(exercise.equipment)}` : ''}${exercise.note ? ` · ${esc(exercise.note)}` : ''}</small></div>
        <div class="rating-actions"><div class="rating-stars" role="radiogroup" aria-label="Calificación de ${esc(exercise.name)}">${[1, 2, 3, 4, 5].map(stars => `<button type="button" role="radio" data-rating-value="${stars}" aria-checked="${rating === stars}" aria-label="${stars} ${stars === 1 ? 'estrella' : 'estrellas'}" title="${stars} ${stars === 1 ? 'estrella' : 'estrellas'}" tabindex="${(rating || 1) === stars ? 0 : -1}" class="${rating >= stars ? 'filled' : ''}"><span aria-hidden="true">★</span></button>`).join('')}</div><button type="button" class="icon-btn rating-clear" data-clear-rating aria-label="Quitar calificación de ${esc(exercise.name)}" title="Quitar calificación" ${rating === null ? 'disabled' : ''}>×</button></div><p class="rating-save-status" role="status">${rating ? `${rating}/5` : 'Sin calificar'}</p></article>`;
    }).join('') : '<p class="training-caption">No hay ejercicios con esos filtros.</p>';
    $$('[data-rating-row]').forEach(row => {
      const exercise = rows[Number(row.dataset.ratingRow)];
      const stars = [...row.querySelectorAll('[data-rating-value]')];
      const clear = row.querySelector('[data-clear-rating]');
      const status = row.querySelector('[role="status"]');
      const prior = ratingEntries(exercise, state.exerciseRatings);
      if (prior.length && exerciseRating(exercise, state.exerciseRatings) === null) {
        status.textContent = `Valoraciones anteriores: ${prior.map(entry => entry[1]).join(' y ')}. Elige una para unificarlas.`;
      }
      const save = async value => {
        if (row.dataset.saving === 'true') return;
        row.dataset.saving = 'true';
        [...stars, clear].forEach(button => { button.disabled = true; });
        status.textContent = 'Guardando…';
        try {
          state.exerciseRatings = await db.updateExerciseRating(exercise, value, exerciseRating(exercise, state.exerciseRatings), ratingEntries(exercise, state.exerciseRatings));
          scheduleRatingSync();
          if (!row.isConnected) return;
          updateReset();
          status.textContent = value === null ? 'Sin calificar' : `${value}/5 · Guardado`;
          stars.forEach(button => {
            const count = Number(button.dataset.ratingValue);
            button.setAttribute('aria-checked', String(count === value));
            button.classList.toggle('filled', value !== null && count <= value);
            button.tabIndex = count === (value || 1) ? 0 : -1;
          });
          $('#rating-count').textContent = `${all.filter(item => exerciseRating(item, state.exerciseRatings) !== null).length}/${all.length} calificados · ${rows.length} visibles`;
        } catch (error) { status.textContent = error.message || 'No se guardó. Vuelve a intentar.'; }
        finally {
          row.dataset.saving = 'false';
          stars.forEach(button => { button.disabled = false; });
          clear.disabled = exerciseRating(exercise, state.exerciseRatings) === null;
        }
      };
      stars.forEach((button, index) => {
        button.onclick = () => save(Number(button.dataset.ratingValue));
        button.onkeydown = async event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? 4 : (index + (event.key === 'ArrowRight' ? 1 : -1) + 5) % 5;
          await save(next + 1); stars[next].focus();
        };
      });
      clear.onclick = () => save(null);
    });
  };
  const panel = $('#rating-round');
  const source = $('#rating-routine');
  const play = $('#rating-play');
  const browse = $('#rating-browse');
  let lastAdvance = -Infinity;
  let busy = false;
  let history = [];
  let round, exercises, storageKey;
  const reset = $('#rating-reset');
  const updateReset = () => {
    reset.disabled = !candidates().some(item => ratingEntries(item, state.exerciseRatings).length);
  };
  let trail = [];
  let position = 0;
  const persist = () => {
    try { localStorage.setItem(storageKey, JSON.stringify({ skipped: round.skipped })); }
    catch { toast('No se pudo guardar el orden de los pendientes.'); }
  };
  const draw = () => {
    const exercise = exercises.get(trail[position]);
    const selected = exercise && exerciseRating(exercise, state.exerciseRatings);
    updateReset();
    const total = exercises.size;
    const rated = [...exercises.values()].filter(item => exerciseRating(item, state.exerciseRatings) !== null).length;
    const last = history.at(-1);
    const title = exercise ? exercise.name : !total ? 'Lista vacía' : rated === total ? 'Lista completa' : 'Valoraciones por revisar';
    const detail = exercise ? [MUSCLE_GROUPS[exerciseFocus(exercise)], exercise.equipment, exercise.note].filter(Boolean).join(' · ') : '';
    const progress = total ? rated / total : 0;
    panel.innerHTML = `<div class="round-top"><strong>${rated} de ${total} valorados</strong><span>${Math.round(progress * 100)}%</span></div>
      <div class="round-track" aria-hidden="true"><i class="done" style="width:${progress * 100}%"></i></div>
      <div class="round-stage" aria-live="polite" aria-atomic="true">
        <div class="round-medal" aria-hidden="true" style="--arc:${progress}turn"><span>${exercise ? '★' : rated === total && total ? '✓' : '·'}</span></div>
        <div class="eyebrow">${total - rated === 1 ? '1 pendiente' : `${total - rated} pendientes`}</div>
        <div class="rating-name"><h3>${esc(title)}</h3>${exercise ? exerciseSearchLink(exercise.name) : ''}</div><small>${esc(detail)}</small></div>
      ${exercise ? `<div class="round-stars" role="group" aria-label="¿Cuánto te gusta ${esc(exercise.name)}?">${[1,2,3,4,5].map(count => `<button data-score="${count}" aria-label="${count} ${count === 1 ? 'estrella' : 'estrellas'}">★</button>`).join('')}</div>
        <div class="round-scale"><span>No me gusta</span><span>Me encanta</span></div>` : '<button class="btn btn-ghost" id="rating-check">Revisar lista</button>'}
      <div class="round-actions"><button class="icon-btn" id="rating-prev" title="Anterior" aria-label="Ejercicio anterior" ${position ? '' : 'disabled'}>←</button>
      <button class="text-action" id="round-undo" ${last ? '' : 'disabled'}>Deshacer${last?.score ? ` · ${last.score} ★` : ''}</button>
      <button class="icon-btn" id="round-skip" title="Siguiente" aria-label="Ejercicio siguiente" ${position + 1 < trail.length || round.remaining.length > 1 ? '' : 'disabled'}>→</button></div>`;
    panel.querySelectorAll('[data-score]').forEach(button => {
      button.classList.toggle('chosen', Number(button.dataset.score) <= selected);
      button.setAttribute('aria-pressed', String(Number(button.dataset.score) === selected));
    });
    $('#rating-prev').onclick = () => { if (!busy && position) { position--; draw(); } };
    const act = async (score, undo = false) => {
      if (busy || !panel.isConnected || (undo && !last)) return;
      busy = true;
      source.disabled = play.disabled = browse.disabled = true;
      const current = undo ? last.exercise : exercise;
      const key = exerciseRatingKey(current);
      const keyboard = panel.contains(document.activeElement);
      try {
        if (score) {
          state.exerciseRatings = await db.updateExerciseRating(current, undo ? last.previous : score, undo ? score : selected, []);
          scheduleRatingSync();
        }
        if (undo) {
          round = history.pop().before;
          trail = last.trail;
          position = last.position;
        } else {
          history.push({ exercise, score, previous: selected, before: round, trail, position });
          if (history.length > 50) history.shift();
          const skipped = round.skipped.filter(item => item !== key);
          if (!score) skipped.push(key);
          round = { skipped, remaining: round.remaining.filter(item => item !== key) };
          if (!score) round.remaining.push(key);
          trail = trail.slice(0, position + 1);
          if (round.remaining.length) trail.push(round.remaining[0]);
          position++;
        }
        persist();
        if (!panel.isConnected) return;
        draw();
        if (keyboard) panel.querySelector('[data-score], #rating-check')?.focus({preventScroll:true});
      } catch (error) { toast(error.message || 'No se guardó. Vuelve a intentarlo.'); }
      finally {
        source.disabled = play.disabled = browse.disabled = busy = false;
      }
    };
    const advance = (event, score) => {
      if (busy || (event.detail && performance.now() - lastAdvance < 250)) return;
      lastAdvance = performance.now();
      act(score);
    };
    panel.querySelectorAll('[data-score]').forEach(button => button.onclick = event => advance(event, Number(button.dataset.score)));
    $('#round-undo').onclick = () => act(last?.score, true);
    $('#round-skip').onclick = event => {
      if (busy) return;
      if (position + 1 < trail.length || selected) { position++; draw(); }
      else advance(event, null);
    };
    if (!exercise) $('#rating-check').onclick = () => {
      $('#rating-search').value = '';
      $('#rating-filter').value = rated < total ? 'unrated' : 'all';
      browse.click();
    };
  };
  const startRound = () => {
    storageKey = `reawaken:round:${source.value}`;
    let saved;
    try { saved = JSON.parse(localStorage.getItem(storageKey)) || {}; } catch { saved = {}; }
    history = [];
    const all = candidates();
    exercises = new Map(all.map(item => [exerciseRatingKey(item), item]));
    round = pendingRatings(all, state.exerciseRatings, saved);
    trail = round.remaining.slice(0, 1);
    position = 0;
    draw();
  };
  const switchMode = list => {
    updateReset();
    panel.hidden = list;
    $('#rating-review').hidden = !list;
    play.setAttribute('aria-pressed', String(!list));
    browse.setAttribute('aria-pressed', String(list));
    if (list) render(); else startRound();
  };
  play.onclick = () => { if (panel.hidden) switchMode(false); };
  browse.onclick = () => { if (!panel.hidden) switchMode(true); };
  source.onchange = () => switchMode(panel.hidden);
  panel.addEventListener('ratingsupdated', () => switchMode(panel.hidden));
  $('#rating-sync').disabled = !sync.status().signedIn;
  $('#rating-sync').onclick = refreshRatings;
  const confirmation = document.createElement('div');
  confirmation.hidden = true;
  confirmation.innerHTML = `<p></p><div class="library-tools"><button id="cf-no">Cancelar</button><button id="cf-yes">Reiniciar</button></div>`;
  reset.parentElement.after(confirmation);
  const cancelReset = () => {
    confirmation.hidden = true;
    reset.hidden = false;
    reset.focus({ preventScroll: true });
  };
  confirmation.querySelector('#cf-no').onclick = cancelReset;
  source.addEventListener('change', () => {
    confirmation.hidden = true;
    reset.hidden = false;
  });
  reset.onclick = () => {
    if (busy || $('[data-saving="true"]')) return;
    const id = source.value;
    const items = candidates();
    const expected = state.exerciseRatings;
    const label = source.selectedOptions[0].text;
    confirmation.querySelector('p').textContent = `¿Quitar las estrellas solo de «${label}»? Las otras listas y el historial se conservan.`;
    confirmation.hidden = false;
    reset.hidden = true;
    confirmation.querySelector('#cf-no').focus();
    confirmation.scrollIntoView({ block: 'nearest' });
    confirmation.querySelector('#cf-yes').onclick = async () => {
      if (busy || !panel.isConnected || source.value !== id) return;
      cancelReset();
      await applyReset(id, items, expected);
    };
  };
  const applyReset = async (id, items, expected) => {
    busy = reset.disabled = source.disabled = play.disabled = browse.disabled = true;
    try {
      state.exerciseRatings = await db.replaceRatings(expected, resetSourceRatings(items, id, expected));
      scheduleRatingSync();
      try { localStorage.removeItem(`reawaken:round:${id}`); } catch {}
      if (panel.isConnected) {
        switchMode(false);
        $('#sheet').scrollTop = 0;
      }
    } catch (error) { toast(error.message); }
    finally {
      busy = source.disabled = play.disabled = browse.disabled = false;
      if (panel.isConnected) updateReset();
    }
  };
  $('#rating-filter').onchange = render;
  $('#rating-search').oninput = render;
  $('#rating-back').onclick = onBack;
  startRound();
}

function openRoutineGenerator(previous = {}) {
  const balance = routineBalance(state.routine || []);
  const muscles = Object.entries(MUSCLE_GROUPS).filter(([group]) => !['none', 'full', 'cardio'].includes(group));
  const choices = (values, selected) => values.map(([value, label]) => `<option value="${value}" ${value === selected ? 'selected' : ''}>${label}</option>`).join('');
  const savedRoutines = state.routines.filter(record => state.routineRevisions.has(record.id));
  const selectedIds = new Set(previous.routineIds || savedRoutines.map(record => record.id));
  const sources = [...savedRoutines, ...state.repertoires];
  const minutes = Number(previous.minutes) || 60;
  const durations = [[30, '30 min'], [45, '45 min'], [60, '1 h'], [90, '1 h 30 min'], [120, '2 h']];
  const customDuration = !durations.some(([value]) => value === minutes);
  const formatTime = value => value < 60 ? `${value} min` : `${Math.floor(value / 60)} h${value % 60 ? ` ${value % 60} min` : ''}`;
  const formatSeconds = value => {
    const seconds = Math.round(value), wholeMinutes = Math.floor(seconds / 60);
    return wholeMinutes ? `${formatTime(wholeMinutes)}${seconds % 60 ? ` ${seconds % 60} s` : ''}` : `${seconds} s`;
  };
  let conditioning = [], conditioningSignature = '';
  let conditioningHasSelection = Object.hasOwn(previous, 'conditioningExerciseId');
  let phaseValuesChosen = Object.hasOwn(previous, 'warmupMinutes') || Object.hasOwn(previous, 'cardioMinutes');
  let mode = previous.mode || 'count';
  let cardioCountChosen = Object.hasOwn(previous, 'cardioCount');
  openSheet(`<div class="routine-catalog plan-builder"><h2>Crear rutina</h2><form id="generator-form" novalidate>
    <nav class="plan-nav" aria-label="Secciones del generador">${['Fuentes', 'Enfoque', 'Sesión'].map((name, index) => `<button type="button" data-plan-step="${index}">${name}</button>`).join('')}</nav>
    <section class="plan-step" id="plan-sources"><h3>¿Qué ejercicios quieres usar?</h3>
    <div class="field"><label for="generator-source">Ejercicios de</label><select id="generator-source" required>${choices([['routines', 'Mis rutinas y listas'], ['personal', 'Rutinas, listas y fichas personales'], ['catalog', 'Catálogo REAWAKEN'], ['both', 'Rutinas, listas y catálogo']], previous.source || 'routines')}</select></div>
    <fieldset class="generator-sources" id="generator-routines"><legend>Rutinas y listas incluidas</legend>${sources.map(record => `<label><input type="checkbox" data-generator-routine value="${esc(record.id)}" ${selectedIds.has(record.id) ? 'checked' : ''}><span><strong>${esc(record.name)}</strong><small>${record.repertoire ? `Lista · ${record.days[0].blocks.length} ejercicios` : `${plural(record.days.length, 'día', 'días')} · ${record.active ? 'En uso' : record.archived ? 'Archivada' : 'Guardada'}`}</small></span></label>`).join('')}</fieldset>
    <label class="plan-check" id="plan-personal"><input type="checkbox" id="generator-personal" ${previous.includePersonal ? 'checked' : ''}>Incluir también mis fichas personales</label>
    <p class="training-caption" id="generator-source-summary"></p>
    <div class="generator-rating-filter"><div class="field"><label for="generator-min-rating">Calificación mínima</label><select id="generator-min-rating">${choices([[0, 'Sin filtro'], [1, '1 estrella o más'], [2, '2 estrellas o más'], [3, '3 estrellas o más'], [4, '4 estrellas o más'], [5, 'Solo 5 estrellas']], Number(previous.minRating) || 0)}</select></div><button type="button" class="text-action" id="generator-rate">Calificar ejercicios</button></div>
    <label class="plan-check"><input type="checkbox" id="generator-favorites" ${previous.preferFavorites !== false ? 'checked' : ''}>Priorizar mis favoritos</label>
    <label class="plan-check" id="plan-unrated"><input type="checkbox" id="generator-unrated" ${previous.allowUnrated ? 'checked' : ''}>Permitir también ejercicios sin calificar</label>
    <button type="button" data-plan-next="1" class="text-action">Elegir enfoque →</button></section>
    <section class="plan-step"><h3>¿Qué quieres mejorar?</h3>
    <div class="field"><label for="generator-goal">Objetivo</label><select id="generator-goal">${choices([['consistency', 'Mantener el hábito'], ['strength', 'Mejorar fuerza'], ['muscle', 'Hipertrofia'], ['endurance', 'Resistencia muscular'], ['conditioning', 'Acondicionamiento']], previous.goal || 'consistency')}</select></div>
    <div class="field"><label for="generator-focus">Enfoque general</label><select id="generator-focus">${choices([['full', 'Cuerpo completo'], ['lower', 'Piernas y glúteos'], ['arms', 'Brazos'], ['upper', 'Tren superior']], previous.focus || 'full')}</select></div>
    ${balance ? `<div class="plan-balance"><strong>Tu rutina activa</strong><p>${esc(MUSCLE_GROUPS[balance.group])} · ${plural(balance.sets, 'serie', 'series')}${balance.other ? `<br>${esc(MUSCLE_GROUPS[balance.other])} · ${plural(balance.otherSets, 'serie', 'series')}` : ''}</p>${balance.other ? `<button type="button" id="plan-suggest" class="text-action">Priorizar ${esc(MUSCLE_GROUPS[balance.other])}</button>` : ''}</div>` : ''}
    <div class="field"><label for="generator-priority">Prioridad principal · opcional</label><select id="generator-priority">${choices([['', 'Sin prioridad extra'], ...muscles], previous.priorityGroup || '')}</select></div>
    <div class="plan-targets"><div class="generator-atlas" id="plan-map"></div><fieldset><legend>Otras prioridades por día</legend>${muscles.map(([group, name]) => `<label><input type="checkbox" data-plan-group="${group}" ${previous.priorityGroups?.includes(group) ? 'checked' : ''}>${esc(name)}</label>`).join('')}</fieldset></div>
    <button type="button" data-plan-next="2" class="text-action">Organizar sesiones →</button></section>
    <section class="plan-step"><h3>¿Cómo quieres entrenar?</h3>
    <div class="seg" role="group" aria-label="Planificar por"><button type="button" data-generator-mode="count">Cantidad</button><button type="button" data-generator-mode="time">Tiempo</button></div>
    <p class="generator-schedule-summary" id="generator-schedule-summary" aria-live="polite"></p>
    <div class="field-grid generator-schedule">
      <div class="field"><label for="generator-days">Días por semana</label><div class="generator-stepper"><button type="button" id="generator-day-less" aria-label="Un día menos">−</button><input id="generator-days" type="number" inputmode="numeric" min="1" max="7" required value="${previous.days || state.profile.daysPerWeek}"><button type="button" id="generator-day-more" aria-label="Un día más">+</button></div></div>
      <div class="field" id="generator-count-field"><label for="generator-count">Ejercicios de trabajo</label><div class="generator-stepper"><button type="button" id="generator-count-less" aria-label="Un ejercicio menos">−</button><input id="generator-count" type="number" inputmode="numeric" min="1" max="12" step="1" required value="${previous.exerciseCount ?? 6}"><button type="button" id="generator-count-more" aria-label="Un ejercicio más">+</button></div></div>
      <div class="field" id="generator-time-field"><label for="generator-duration">Tiempo total por sesión</label><select id="generator-duration">${choices([...durations, ['custom', 'A medida']], customDuration ? 'custom' : minutes)}</select></div>
    </div>
    <div class="field" id="generator-custom-duration" ${customDuration ? '' : 'hidden'}><label for="generator-minutes">Tiempo disponible · minutos</label><input id="generator-minutes" type="number" inputmode="numeric" min="15" max="120" step="1" required value="${minutes}"></div>
    <div class="field" id="generator-cardio-count-field"><label for="generator-cardio-count">Cardio aparte</label><select id="generator-cardio-count">${choices([[0, 'Sin cardio'], [1, '1 bloque · al final'], [2, '2 bloques · inicio y final']], previous.cardioCount ?? 2)}</select></div>
    <label class="plan-check" id="plan-pairs"><input type="checkbox" id="generator-pairs" ${previous.supersets ? 'checked' : ''}>Agrupar en superseries compatibles</label>
    <details class="generator-options generator-session-parts" id="generator-session-parts"><summary><span id="generator-parts-title">Cardio</span><span id="generator-parts-summary"></span></summary>
      <div class="field"><label for="generator-conditioning">Cardio de tus fuentes</label><select id="generator-conditioning"></select></div>
      <p class="training-caption" id="generator-conditioning-status"></p>
      <div class="field" id="generator-cardio-mode-field"><label for="generator-cardio-mode">Cardio al final</label><select id="generator-cardio-mode">${choices([['fixed', 'Duración fija'], ['remaining', 'Completar tiempo total']], previous.cardioMode || 'fixed')}</select></div>
      <div class="field-grid"><div class="field" id="generator-warmup-field"><label for="generator-warmup" id="generator-warmup-label">Calentamiento · min</label><input id="generator-warmup" type="number" inputmode="numeric" min="0" max="30" step="1" required value="${previous.warmupMinutes ?? 0}"></div>
      <div class="field" id="generator-cardio-fixed"><label for="generator-cardio-minutes">Cardio · min</label><input id="generator-cardio-minutes" type="number" inputmode="numeric" min="0" max="60" step="1" required value="${previous.cardioMinutes ?? 0}"></div></div>
    </details>
    <details class="generator-options"><summary>Más opciones</summary><div class="field-grid">
      <div class="field"><label for="generator-experience">Experiencia</label><select id="generator-experience">${choices([['returning', 'Empezando o retomando'], ['regular', 'Entreno habitualmente']], previous.experience || 'returning')}</select></div>
      <div class="field"><label for="generator-rest">Descanso por defecto · s</label><input id="generator-rest" type="number" inputmode="numeric" min="1" max="3600" required value="${previous.restSeconds || state.restSeconds}"></div>
      <div class="field"><label for="generator-equipment">Equipo</label><select id="generator-equipment"><option value="">Cualquier equipo</option>${exerciseEquipmentValues().map(value => `<option value="${esc(value)}" ${value === previous.equipment ? 'selected' : ''}>${esc(value)}</option>`).join('')}</select></div>
    </div></details>
    </section><p id="generator-error" class="correction-error" role="alert"></p><div class="sheet-form-actions"><button class="btn btn-primary" type="submit">Ver propuesta</button><button class="btn btn-ghost" type="button" id="generator-cancel">Cancelar</button></div></form></div>`);
  $('#sheet .sheet-toolbar').prepend($('.plan-builder h2'));
  const steps = $$('.plan-step');
  const nav = $$('[data-plan-step]');
  const updateStep = () => {
    const active = Math.max(0, steps.findLastIndex(step => step.getBoundingClientRect().top <= $('.plan-nav').getBoundingClientRect().bottom + 48));
    nav.forEach((button, index) => button.setAttribute('aria-current', index === active ? 'step' : 'false'));
  };
  const sheet = $('#sheet');
  const form = $('#generator-form');
  const track = () => {
    if (!form.isConnected) return sheet.removeEventListener('scroll', track);
    updateStep();
  };
  sheet.addEventListener('scroll', track, { passive: true });
  $$('[data-plan-step], [data-plan-next]').forEach(button => button.onclick = () => {
    const step = steps[Number(button.dataset.planStep ?? button.dataset.planNext)];
    step.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  });
  updateStep();
  const extraPriorities = () => $$('[data-plan-group]:checked').map(input => input.dataset.planGroup);
  const updateMap = () => {
    const primary = $('#generator-priority').value;
    $$('[data-plan-group]').forEach(input => {
      input.disabled = input.dataset.planGroup === primary;
      if (input.disabled) input.checked = false;
    });
    $('#plan-map').innerHTML = muscleAtlas([primary, ...extraPriorities()].filter(Boolean));
  };
  $('#generator-priority').onchange = updateMap;
  $$('[data-plan-group]').forEach(input => { input.onchange = updateMap; });
  if ($('#plan-suggest')) $('#plan-suggest').onclick = () => { $('#generator-priority').value = balance.other; updateMap(); };
  updateMap();
  const selectedRoutineIds = () => $$('[data-generator-routine]:checked').map(input => input.value);
  const selectedConditioning = () => conditioning.find(choice => choice.key === $('#generator-conditioning').value);
  const readOptions = () => ({ mode, exerciseCount: Number($('#generator-count').value), cardioCount: Number($('#generator-cardio-count').value),
    source: $('#generator-source').value, days: Number($('#generator-days').value),
    minutes: Number($('#generator-minutes').value), goal: $('#generator-goal').value,
    experience: $('#generator-experience').value, focus: $('#generator-focus').value,
    priorityGroup: $('#generator-priority').value,
    priorityGroups: extraPriorities(), preferFavorites: $('#generator-favorites').checked,
    allowUnrated: $('#generator-unrated').checked && Number($('#generator-min-rating').value) > 0,
    includePersonal: $('#generator-source').value === 'personal' || ($('#generator-source').value === 'both' && $('#generator-personal').checked),
    supersets: mode === 'count' && $('#generator-pairs').checked,
    restSeconds: Number($('#generator-rest').value), equipment: $('#generator-equipment').value,
    minRating: Number($('#generator-min-rating').value), routineIds: selectedRoutineIds(),
    warmupMinutes: mode === 'count' && Number($('#generator-cardio-count').value) !== 2 ? 0 : Number($('#generator-warmup').value),
    cardioMinutes: mode === 'count' && Number($('#generator-cardio-count').value) === 0 ? 0 : Number($('#generator-cardio-minutes').value),
    cardioMode: mode === 'count' ? 'fixed' : $('#generator-cardio-mode').value, conditioningExerciseId: selectedConditioning()?.id || '',
    conditioningSourceId: selectedConditioning()?.sourceId || '', idPrefix: `generated-${uid()}` });
  $('#generator-rate').onclick = () => {
    const options = readOptions();
    openExerciseRatings(options.source === 'catalog' ? 'catalog' : options.routineIds[0], () => openRoutineGenerator(options));
  };
  const refresh = () => {
    const byCount = mode === 'count';
    const days = Number($('#generator-days').value);
    const available = Number($('#generator-minutes').value);
    const count = Number($('#generator-count').value);
    $$('[data-generator-mode]').forEach(button => { const selected = button.dataset.generatorMode === mode; button.classList.toggle('on', selected); button.setAttribute('aria-pressed', String(selected)); });
    $('#generator-count-field').hidden = !byCount;
    $('#generator-count').disabled = !byCount;
    $('#generator-count-less').disabled = !byCount || count <= 1;
    $('#generator-count-more').disabled = !byCount || count >= 12;
    $('#generator-time-field').hidden = byCount;
    $('#generator-duration').disabled = byCount;
    $('#generator-minutes').disabled = byCount;
    $('#generator-custom-duration').hidden = byCount || $('#generator-duration').value !== 'custom';
    $('#generator-cardio-count-field').hidden = !byCount;
    $('#generator-cardio-count').disabled = !byCount;
    $('#generator-day-less').disabled = days <= 1;
    $('#generator-day-more').disabled = days >= 7;
    const source = $('#generator-source').value;
    const selected = sources.filter(record => selectedRoutineIds().includes(record.id));
    const names = new Set(selected.flatMap(record => record.days.flatMap(day => day.blocks.flatMap(block => block.movements.map(movement => exerciseNameKey(canonicalExerciseName(movement.name)))))));
    $('#generator-routines').hidden = source === 'catalog' || !sources.length;
    $('#generator-source-summary').textContent = source === 'catalog' ? 'Catálogo REAWAKEN' : `${plural(selected.length, 'fuente seleccionada', 'fuentes seleccionadas')} · ${plural(names.size, 'ejercicio', 'ejercicios')}${source === 'personal' || source === 'both' ? ' · Incluye fichas personales' : ''}${source === 'both' ? ' y catálogo' : ''}`;
    const includePersonal = source === 'personal' || (source === 'both' && $('#generator-personal').checked);
    $('#plan-personal').hidden = source !== 'both';
    $('#plan-pairs').hidden = !byCount;
    $('#plan-unrated').hidden = !Number($('#generator-min-rating').value);
    if (source === 'both' && !includePersonal) $('#generator-source-summary').textContent = `${plural(selected.length, 'fuente seleccionada', 'fuentes seleccionadas')} · ${names.size} ejercicios + catálogo`;
    conditioning = conditioningChoices(source, { catalog: EXERCISE_CATALOG, routines: selected, exercises: includePersonal ? state.exercises : [] });
    const signature = JSON.stringify(conditioning.map(choice => [choice.key, choice.name]));
    const chooser = $('#generator-conditioning');
    if (signature !== conditioningSignature) {
      const current = chooser.value || (!conditioningSignature && previous.conditioningExerciseId ? JSON.stringify([previous.conditioningSourceId || '', previous.conditioningExerciseId]) : '');
      chooser.innerHTML = conditioning.length ? '<option value="">Elige un ejercicio</option>' + conditioning.map(choice => `<option value="${esc(choice.key)}">${esc(choice.name)} · ${esc(choice.sourceName)}</option>`).join('') : '<option value="">Sin opciones en estas fuentes</option>';
      chooser.value = conditioning.some(choice => choice.key === current) ? current : conditioningHasSelection ? '' : conditioning[0]?.key || '';
      conditioningHasSelection ||= Boolean(chooser.value);
      conditioningSignature = signature;
    }
    if (!phaseValuesChosen && conditioning.length) {
      $('#generator-warmup').value = '5';
      $('#generator-cardio-minutes').value = '15';
      phaseValuesChosen = true;
    }
    if (!cardioCountChosen) $('#generator-cardio-count').value = conditioning.length ? '2' : '0';
    const cardioCount = Number($('#generator-cardio-count').value);
    chooser.disabled = !conditioning.length;
    $('#generator-conditioning-status').textContent = !conditioning.length ? 'Las fuentes no incluyen cardio. Elige otra fuente para añadirlo; no usaremos un ejercicio externo.' : !chooser.value ? 'Elige un ejercicio de estas fuentes para el calentamiento y el cardio.' : '';
    const fillCardio = !byCount && $('#generator-cardio-mode').value === 'remaining';
    chooser.required = byCount ? cardioCount > 0 : Number($('#generator-warmup').value) > 0 || fillCardio || Number($('#generator-cardio-minutes').value) > 0;
    $('#generator-cardio-mode-field').hidden = byCount;
    $('#generator-cardio-mode').disabled = byCount;
    $('#generator-warmup-field').hidden = byCount && cardioCount !== 2;
    $('#generator-warmup').disabled = byCount && cardioCount !== 2;
    $('#generator-warmup').min = byCount ? '1' : '0';
    $('#generator-warmup-label').textContent = byCount ? 'Cardio inicial · min' : 'Calentamiento · min';
    $('#generator-cardio-fixed').hidden = fillCardio || (byCount && cardioCount === 0);
    $('#generator-cardio-minutes').disabled = fillCardio || (byCount && cardioCount === 0);
    $('#generator-cardio-minutes').min = byCount ? '1' : '0';
    $('#generator-parts-title').textContent = byCount ? 'Cardio' : 'Calentamiento y cardio';
    $('#generator-parts-summary').textContent = byCount ? `${cardioCount} ${cardioCount === 1 ? 'bloque' : 'bloques'}` : `${Number($('#generator-warmup').value) || 0} min + ${fillCardio ? 'restante' : `${Number($('#generator-cardio-minutes').value) || 0} min`}`;
    $('#generator-schedule-summary').textContent = `${days >= 1 && days <= 7 ? plural(days, 'día', 'días') : 'Elige los días'} · ${byCount ? `${count} ejercicios + ${cardioCount} cardio` : available >= 15 && available <= 120 ? `${formatTime(available)} en total` : 'Elige la duración'}`;
  };
  $$('[data-generator-mode]').forEach(button => { button.onclick = () => { mode = button.dataset.generatorMode; refresh(); }; });
  $('#generator-duration').onchange = () => {
    const value = $('#generator-duration').value;
    $('#generator-custom-duration').hidden = value !== 'custom';
    if (value !== 'custom') $('#generator-minutes').value = value;
    refresh();
    if (value === 'custom') $('#generator-minutes').focus();
  };
  $('#generator-days').oninput = refresh;
  $('#generator-count').oninput = refresh;
  $('#generator-count-less').onclick = () => { $('#generator-count').stepDown(); refresh(); };
  $('#generator-count-more').onclick = () => { $('#generator-count').stepUp(); refresh(); };
  $('#generator-cardio-count').onchange = () => {
    cardioCountChosen = true;
    const count = Number($('#generator-cardio-count').value);
    if (count > 0 && !Number($('#generator-cardio-minutes').value)) $('#generator-cardio-minutes').value = '15';
    if (count === 2 && !Number($('#generator-warmup').value)) $('#generator-warmup').value = '5';
    refresh();
  };
  $('#generator-minutes').oninput = refresh;
  $('#generator-source').onchange = refresh;
  $('#generator-min-rating').onchange = refresh;
  $('#generator-personal').onchange = refresh;
  $('#generator-conditioning').onchange = refresh;
  for (const selector of ['#generator-warmup', '#generator-cardio-minutes', '#generator-cardio-mode']) {
    $(selector).oninput = () => { phaseValuesChosen = true; refresh(); };
  }
  $$('[data-generator-routine]').forEach(input => { input.onchange = refresh; });
  $('#generator-day-less').onclick = () => { $('#generator-days').stepDown(); refresh(); };
  $('#generator-day-more').onclick = () => { $('#generator-days').stepUp(); refresh(); };
  $('#generator-cancel').onclick = () => closeSheet();
  refresh();
  $('#generator-form').onsubmit = event => {
    event.preventDefault();
    if (!event.currentTarget.checkValidity()) {
      const invalid = event.currentTarget.querySelector(':invalid');
      const details = invalid?.closest('details');
      if (details) details.open = true;
      invalid?.reportValidity();
      return;
    }
    showProposal(readOptions());
  };
  function showProposal(options, activeDay = 0) {
    try {
      if (options.source === 'routines' && sources.length && !options.routineIds.length) throw new Error('Elige al menos una rutina o lista como fuente.');
      const proposal = generateRoutine(options, { catalog: EXERCISE_CATALOG,
        routines: sources.filter(record => options.routineIds.includes(record.id)), exercises: state.exercises, ratings: state.exerciseRatings });
      const movementRow = (movement, block, position, dayIndex) => {
        const reason = movement.selection;
        const details = reason ? [reason.priority ? 'Prioridad' : '', reason.rating ? `${reason.rating} ★` : '', reason.origin, reason.prescribed ? 'Pauta original' : 'Reps según objetivo'].filter(Boolean).join(' · ') : '';
        const prescription = movement.timer ? `${formatSeconds(movement.timer)}${block.sets > 1 ? ` · ${block.sets} intervalos` : ''}` : `${block.sets} series · ${movement.reps} reps`;
        return `<li data-generator-kind="${reason ? 'work' : 'cardio'}"><span class="generator-position">${position + 1}</span><div>
          ${block.tag ? `<span class="generator-phase">${esc(block.tag)}</span>` : ''}<strong>${esc(movement.name)}</strong>
          <small>${esc(prescription)}${block.rest ? ` · ${block.rest} s descanso` : ''}</small>
          <span class="generator-muscle">${esc(MUSCLE_GROUPS[exerciseFocus(movement)])}</span>
          ${details ? `<small>${esc(details)}</small>` : ''}
          ${reason?.alternatives.length ? `<select class="plan-swap" aria-label="Sustituir ${esc(movement.name)}" data-swap-day="${dayIndex}" data-slot="${reason.slot}"><option value="">Sustituir…</option>${reason.alternatives.map(name => `<option value="${esc(name)}">${esc(name)}</option>`).join('')}</select>` : ''}</div>
          <a class="generator-image-link" href="${esc(imageSearchUrl(movement.name))}" target="_blank" rel="noopener noreferrer" aria-label="Buscar imágenes de ${esc(movement.name)} en Google" title="Google Imágenes">↗</a></li>`;
      };
      openSheet(`<div class="routine-catalog plan-preview"><div class="generator-heading"><span class="eyebrow">Borrador sin guardar</span><h2>Tu nueva rutina</h2><p id="generator-time-budget">${plural(proposal.days.length, 'día', 'días')} · ${options.mode === 'count' ? `${options.exerciseCount} ejercicios + ${options.cardioCount} cardio` : `Objetivo ${formatTime(options.minutes)} en total`}</p></div>
        <div class="generator-day-tabs" role="tablist" aria-label="Días de la propuesta">${proposal.days.map((day, index) => `<button id="generator-day-tab-${index}" role="tab" data-generator-day="${index}" aria-controls="generator-day-${index}" aria-selected="${index === 0}" tabindex="${index === 0 ? 0 : -1}">${esc(day.label)}</button>`).join('')}</div>
        <div class="generator-preview">${proposal.days.map((day, index) => `<section id="generator-day-${index}" role="tabpanel" aria-labelledby="generator-day-tab-${index}" ${index ? 'hidden' : ''}><div class="generator-day-summary"><div><span class="eyebrow">${options.mode === 'count' ? 'Trabajo por sesión' : 'Tiempo total estimado'}</span><h3>${options.mode === 'count' ? `${options.exerciseCount} ejercicios` : `~${formatTime(day.estimatedMinutes)}`}</h3><span>${options.mode === 'count' ? `${options.cardioCount} bloques de cardio aparte` : plural(day.blocks.length, 'bloque', 'bloques')}</span></div><div class="generator-atlas">${muscleAtlas(dayFocus(day))}</div></div>
        <details class="generator-time-details"><summary>${options.mode === 'count' ? `Tiempo orientativo · ~${formatTime(day.estimatedMinutes)}` : 'Distribución del tiempo'}</summary><p class="training-caption">Supuestos: 3 s por repetición y 1 min por cambio de bloque, más descansos y tiempos elegidos. No es tu ritmo medido.</p><dl>${[['Calentamiento', 'warmupSeconds'], ['Trabajo muscular', 'strengthSeconds'], ['Descansos', 'restSeconds'], ['Cambios de equipo', 'transitionSeconds'], ['Cardio', 'cardioSeconds']].map(([label, key]) => `<div><dt>${label}</dt><dd data-time-part="${key}" data-seconds="${day.timing[key]}">${formatSeconds(day.timing[key])}</dd></div>`).join('')}</dl></details>
        <p class="training-caption">${esc(dayMuscleLabel(day))}</p>
        <ol>${day.blocks.flatMap(block => block.movements.map(movement => ({ movement, block }))).map(({ movement, block }, position) => movementRow(movement, block, position, index)).join('')}</ol></section>`).join('')}</div>
        ${proposal.warnings.length > 2 ? `<ul class="generator-warnings">${proposal.warnings.slice(2).map(warning => `<li>${esc(warning)}</li>`).join('')}</ul>` : ''}<details class="generator-options"><summary>Sobre esta propuesta</summary>${proposal.warnings.slice(0, 2).map(warning => `<p class="training-caption">${esc(warning)}</p>`).join('')}</details>
        <button class="text-action plan-again" id="generator-again">${ED_ICON.restore} Otra propuesta</button>
        <div class="sheet-form-actions"><button class="btn btn-primary" id="generator-edit">Revisar y editar</button><button class="btn btn-ghost" id="generator-back">Cambiar opciones</button></div></div>`);
      $('#sheet .sheet-toolbar').prepend($('.plan-preview h2'));
      const tabs = $$('[data-generator-day]');
      const selectDay = index => {
        activeDay = index;
        tabs.forEach((button, position) => {
          button.setAttribute('aria-selected', String(position === index));
          button.tabIndex = position === index ? 0 : -1;
          $(`#generator-day-${position}`).hidden = position !== index;
        });
      };
      tabs.forEach((button, index) => {
        button.onclick = () => selectDay(index);
        button.onkeydown = event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
          selectDay(next); tabs[next].focus();
        };
      });
      selectDay(activeDay);
      $('#generator-again').onclick = () => showProposal({ ...options, variation: (options.variation || 0) + 1, replacements: [] }, activeDay);
      $$('[data-swap-day]').forEach(select => select.onchange = () => {
        if (!select.value) return;
        const replacements = structuredClone(options.replacements || []);
        replacements[activeDay] ||= [];
        replacements[activeDay][Number(select.dataset.slot)] = select.value;
        const scroll = $('#sheet').scrollTop;
        showProposal({ ...options, replacements }, activeDay);
        $('#sheet').scrollTop = scroll;
      });
      $('#generator-back').onclick = () => openRoutineGenerator(options);
      $('#generator-edit').onclick = () => {
        for (const day of proposal.days) {
          day.subtitle = '';
          for (const block of day.blocks) for (const movement of block.movements) delete movement.selection;
        }
        openEditor(proposal.days, proposal.warnings, {
          name: 'Rutina personalizada', activate: false, source: 'generated', generation: proposal.provenance
        });
      };
    } catch (error) {
      if (!form.isConnected) {
        toast(error.message);
        return;
      }
      $('#generator-error').textContent = error.message;
      $('#generator-error').scrollIntoView({ block: 'nearest' });
      if (/cardio|calentamiento/i.test(error.message)) $('#generator-session-parts').open = true;
    }
  }
}

async function renderSettings() {
  const profile = state.profile;
  $('#settings-profile').innerHTML = `<span class="settings-monogram" aria-hidden="true">${esc(profile.name.split(/\s+/).map(part => part[0]).slice(0, 2).join('') || 'R')}</span><span class="settings-profile-copy"><strong>${esc(profile.name || 'Tu perfil')}</strong><small>${esc([profile.sport, profile.coach ? `Coach ${profile.coach}` : ''].filter(Boolean).join(' · '))}</small></span><svg class="profile-edit-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z"/></svg>`;
  renderInBodyReminder();
  const notice = $('#storage-notice');
  $('#multimedia-audio').checked = state.multimediaAudio;
  $('#multimedia-audio').disabled = !navigator.audioSession;
  $('#audio-support').textContent = navigator.audioSession ? 'Puede interrumpir tu música. Las alertas en segundo plano no están garantizadas.' : 'No disponible en este navegador.';
  $('#training-preferences-summary').textContent = trainingPreferencesSummary();
  const standalone = isStandalone();
  const { persisted } = await requestPersistence();

  if (!standalone) {
    notice.innerHTML = `<div class="notice warn">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 9v5M12 17.5v.5"/><circle cx="12" cy="12" r="9"/></svg>
      <div><b>Disponible para instalar.</b> Conserva un respaldo de tus registros aunque uses la app instalada.</div>
    </div>`;
  } else {
    notice.innerHTML = `<div class="notice ok">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 13l4 4L19 7"/></svg>
      <div>Instalada en la pantalla de inicio${persisted ? ' y con almacenamiento persistente' : ''}. Aun así, exporta un respaldo de vez en cuando.</div>
    </div>`;
  }

  const last = await db.getMeta('lastBackup');
  $('#last-backup').textContent = last
    ? `Último respaldo: ${fmtDate(last, { day: 'numeric', month: 'long', year: 'numeric' })}`
    : 'Copia opcional en archivo JSON';

  const est = await storageEstimate();
  const finished = state.sessions.filter(s => s.finishedAt).length;
  const sessionCount = plural(finished, 'sesión', 'sesiones');
  const meas = `${state.measures.length} ${state.measures.length === 1 ? 'medición' : 'mediciones'}`;
  $('#storage-info').textContent = est
    ? `${sessionCount} · ${meas} · ${(est.usage / 1024).toFixed(0)} KB usados`
    : `${sessionCount} · ${meas}`;

  $('#routine-change').textContent = profile.routineChangeDate ? fmtDate(new Date(profile.routineChangeDate + 'T12:00:00'), { day: 'numeric', month: 'long', year: 'numeric' }) : 'Sin fecha programada';

  const mv = state.routine.reduce((a, d) => a + d.blocks.reduce((b, bl) => b + bl.movements.length, 0), 0);
  const activeName = activeRoutineRecord()?.name;
  $('#routine-summary').textContent = state.routine.length ? `${activeName ? `${activeName} · ` : ''}${plural(profile.daysPerWeek, 'día', 'días')}/sem. · ${plural(mv, 'ejercicio', 'ejercicios')}` : 'Sin rutina activa';
  const personalCount = personalExerciseViews().length;
  $('#exercise-summary').textContent = `${personalCount} ${personalCount === 1 ? 'ejercicio guardado aquí' : 'ejercicios guardados aquí'} · ${EXERCISE_CATALOG.length} de catálogo`;

  applyTheme(state.theme);
  await renderSync();
}

/* ============================== Arranque ============================== */

async function loadAll({ preserveSession = false } = {}) {
  const liveSession = preserveSession ? state.session : null;
  // Los registros con `deletedAt` son lápidas para sincronizar: no se muestran.
  state.sessions = ((await db.allSessions()) || []).filter(s => !s.deletedAt);
  state.measures = ((await db.allMeasures()) || []).filter(m => !m.deletedAt).sort((a, b) => a.at - b.at);
  state.exercises = ((await db.allExercises()) || []).filter(exercise => !exercise.deletedAt).map(exercise => ({
    ...exercise,
    sources: Array.isArray(exercise.sources) && exercise.sources.length ? exercise.sources : [exercise.source].filter(Boolean),
    nameKey: exercise.nameKey || exerciseNameKey(exercise.name)
  }));
  state.session = state.sessions.find(s => !s.finishedAt) || null;
  if (liveSession && state.session?.id === liveSession.id) {
    liveSession.routineSnapshot ||= state.session.routineSnapshot;
    state.session = liveSession;
    state.sessions = state.sessions.map(session => session.id === liveSession.id ? liveSession : session);
  }
}

function bindGlobal() {
  const updateNavigationInset = () => {
    const height = $('#tabbar').getBoundingClientRect().height;
    if (height > 0) document.documentElement.style.setProperty('--nav-height', `${Math.ceil(height)}px`);
  };
  if (typeof ResizeObserver === 'function') new ResizeObserver(updateNavigationInset).observe($('#tabbar'));
  window.addEventListener('resize', updateNavigationInset);
  updateNavigationInset();
  $$('.open-training-progress').forEach(button => { button.onclick = () => trainingUI.openProgress('week', Date.now()); });
  $('#btn-achievements').onclick = openAchievements;
  $('#btn-functions').onclick = openFunctions;
  $('#btn-training-preferences').onclick = openTrainingPreferences;
  for (const type of ['pointerdown', 'keydown', 'input']) $('#blocks').addEventListener(type, noteWorkoutInteraction, true);
  $('#btn-personal-setup').onclick = openPersonalSetup;
  $('#retry-session-save').onclick = () => saveSession(true)?.catch(warnSessionSave);
  sync.onSyncChange(updateSaveStatus);
  window.addEventListener('online', updateSaveStatus);
  window.addEventListener('offline', updateSaveStatus);
  $('#settings-profile').onclick = () => openProfile();
  $('#btn-routine-date').onclick = () => openProfile(true);
  $('#btn-settings-inbody').onclick = openNewMeasure;
  $('#multimedia-audio').onchange = async event => {
    const enabled = event.target.checked;
    try {
      await db.setMeta('multimediaAudio', enabled);
      scheduleAccountBackup();
      state.multimediaAudio = enabled;
      if (!enabled) stopCountdownSound();
    } catch {
      event.target.checked = state.multimediaAudio;
      toast('No se pudo guardar la opción de audio');
    }
  };
  $('#btn-test-audio').onclick = async () => {
    const button = $('#btn-test-audio');
    button.disabled = true;
    stopCountdownSound();
    await prepareCountdownAudio();
    if (countdownAudio?.state === 'running') playCountdownSound();
    else toast('El navegador no permitió reproducir audio');
    button.disabled = false;
  };
  if (window.visualViewport) {
    const resizeSheet = () => {
      const viewport = window.visualViewport;
      const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      document.documentElement.style.setProperty('--keyboard-inset', `${inset}px`);
    };
    window.visualViewport.addEventListener('resize', resizeSheet);
    window.visualViewport.addEventListener('scroll', resizeSheet);
    resizeSheet();
  }
  $('#app-version').textContent = `REAWAKEN · ${APP_VERSION}`;
  bindDisclosures(document);
  $('#btn-check-update').onclick = checkForUpdate;
  sync.onSyncChange(() => { if (state.view === 'settings') renderSync(); });
  window.addEventListener('online', backupAndRefresh);
  window.addEventListener('offline', () => { if (state.view === 'settings') renderSync(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleAccountBackup(); });
  $$('.tab').forEach(t => {
    t.onclick = () => {
      const v = t.dataset.view;
      setView(v);
      if (v === 'home') renderHome();
      if (v === 'body') renderBody();
      if (v === 'history') renderHistory();
      if (v === 'settings') renderSettings();
      window.scrollTo({ top: state.viewScroll[v] || 0 });
    };
  });

  $('#btn-back').onclick = () => { setView('home'); renderHome(); };

  $('#btn-workout-menu').onclick = openWorkoutMenu;
  $('#rt-close').onclick = hideRest;
  $('#rt-toggle').onclick = toggleCountdown;
  $$('.rt-chip[data-rest]').forEach(b => { b.onclick = () => startRest(+b.dataset.rest); });
  $('#btn-finish').onclick = async () => {
    const p = sessionProgress(state.session);
    if (p.done === 0) return toast('Aún no registras ninguna serie');
    if (p.pct < 100) {
      const ok = await confirmSheet({
        title: '¿Terminar ya?',
        body: `Llevas ${p.done} de ${p.total} series (${p.pct}%). Se guardará tal cual.`,
        confirm: 'Terminar', cancel: 'Seguir entrenando'
      });
      if (!ok) return;
    }
    finishWorkout();
  };

  $('#btn-discard').onclick = async () => {
    if (!state.session || discardingSessionId) return;
    const session = state.session;
    const ok = await confirmSheet({
      title: 'Descartar sesión',
      body: 'Se borrará todo lo que registraste en esta sesión. No se puede deshacer.',
      confirm: 'Descartar', cancel: 'Cancelar', danger: true
    });
    if (!ok || state.session?.id !== session.id || discardingSessionId) return;
    const pendingWeight = state.sessionSaveStatus === 'saving';
    discardingSessionId = session.id;
    const restoreControls = freezeControls($$('#view-workout button, #view-workout input, #view-workout textarea'));
    try {
      clearTimeout(saveTimer);
      await saveQueue;
      await db.deleteSession(session.id);
      state.sessions = state.sessions.filter(item => item.id !== session.id);
      state.session = null;
      setView('home'); renderHome();
      toast('Sesión descartada');
      scheduleAccountBackup();
    } catch (error) {
      console.error('No se pudo descartar la sesión.', error);
      toast('No se pudo descartar. Tu sesión sigue abierta; vuelve a intentarlo.');
    } finally {
      discardingSessionId = null;
      restoreControls();
      if (pendingWeight && state.session?.id === session.id) saveSession();
    }
  };

  $('#btn-export').onclick = exportBackup;
  $('#btn-import').onclick = () => $('#file-input').click();

  $('#btn-edit-routine').onclick = openRoutineCatalog;
  $('#btn-exercise-library').onclick = openExerciseLibrary;
  $('#btn-exercise-ratings').onclick = () => openExerciseRatings(state.routineId);
  $('#stats-battery').onclick = event => {
    event.currentTarget.focus({ preventScroll: true });
    trainingUI.openBattery();
  };
  $('#stats-muscle-work').onclick = event => {
    event.currentTarget.focus({ preventScroll: true });
    trainingUI.openMuscleWork();
  };

  $('#ed-cancel').onclick = async () => {
    if (state.edDirty) {
      const ok = await confirmSheet({
        title: 'Salir sin guardar', body: 'Se pierden los cambios de la rutina.',
        confirm: 'Descartar cambios', cancel: 'Seguir editando', danger: true
      });
      if (!ok) return;
    }
    clearEditorDraft();
    state.draft = null;
    state.draftRoutineId = null;
    state.draftBaseline = state.draftGeneration = null;
    state.draftRoutineName = '';
    setView('settings'); renderSettings();
  };

  let savingRoutine = false;
  $('#ed-save').onclick = async () => {
    if (savingRoutine) return;
    if (!edValidate()) return;
    const controls = $$('#view-editor button, #view-editor input, #view-editor select, #view-editor textarea');
    savingRoutine = true;
    const restoreControls = freezeControls(controls);
    try {
      state.draftRoutineName = $('#ed-routine-name').value.trim() || 'Nueva rutina';
      state.draftActivate = $('#ed-activate-routine').checked;
      const endedCycle = await saveRoutine(state.draft, state.draftRoutineName, $('#ed-new-cycle').checked);
      clearEditorDraft();
      state.draft = null;
      state.draftRoutineId = null;
      state.draftBaseline = state.draftGeneration = null;
      state.edDirty = false;
      setView('home'); renderHome(); renderSettings();
      sync.syncQuietly();
      toast('Rutina guardada');
      if (endedCycle) trainingUI.openProgress('cycle', Date.now(), endedCycle);
    } catch (e) {
      toast(e.message);
    } finally {
      savingRoutine = false;
      restoreControls();
    }
  };
  bindEditor();
  $('#ed-routine-name').oninput = event => { state.draftRoutineName = $('#ed-routine-name').value; edTouch(event.target); };
  $('#ed-activate-routine').onchange = () => { state.draftActivate = $('#ed-activate-routine').checked; edTouch(); };
  $('#file-input').onchange = (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) importBackup(f);
  };

  $('#btn-wipe').onclick = async () => {
    const ok = await confirmSheet({
      title: 'Borrar todo',
      body: 'Se eliminarán tus sesiones y mediciones. Si usas sincronización, el borrado se enviará también a tus otros dispositivos. Exporta un respaldo antes de continuar.',
      confirm: 'Sí, borrar todo', cancel: 'Cancelar', danger: true
    });
    if (!ok) return;
    clearTimeout(saveTimer);
    await saveQueue;
    await db.clearSessions();
    await db.clearMeasures();
    state.sessions = []; state.session = null; state.measures = [];
    renderHome(); renderBody(); renderHistory(); renderSettings();
    toast('Datos borrados');
  };

  $('#btn-add-measure').onclick = openNewMeasure;

  $$('#theme-seg button').forEach(b => {
    b.onclick = () => setTheme(b.dataset.themeOpt);
  });

  $('#sheet-backdrop').onclick = (e) => { if (e.target.id === 'sheet-backdrop') closeSheet(); };
  document.addEventListener('keydown', event => {
    if (!$('#sheet-backdrop').classList.contains('show')) return;
    if (event.key === 'Escape') { event.preventDefault(); closeSheet(); }
    if (event.key !== 'Tab') return;
    const controls = $$('#sheet button, #sheet input, #sheet textarea, #sheet select, #sheet a[href]').filter(el => !el.disabled && el.getClientRects().length);
    const first = controls[0], last = controls.at(-1);
    if (!first) { event.preventDefault(); return; }
    if (event.shiftKey && (document.activeElement === first || document.activeElement === $('#sheet'))) {
      event.preventDefault(); last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === $('#sheet'))) {
      event.preventDefault(); first.focus();
    }
  });

  // Guardado defensivo al salir de la app (iOS puede matarla en segundo plano)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveSession(true)?.catch(warnSessionSave);
    else { tickCountdown(); renderInBodyReminder(); renderRoutineAlert(); processAutoFinish(); }
  });
  window.addEventListener('pagehide', () => saveSession(true)?.catch(warnSessionSave));

  let reminderDate = dateKey(Date.now());
  setInterval(() => {
    if (state.view === 'workout' && state.session) updateWorkoutHeader();
    if (document.visibilityState === 'visible') processAutoFinish();
    if (reminderDate !== dateKey(Date.now())) {
      reminderDate = dateKey(Date.now());
      renderInBodyReminder(); renderRoutineAlert();
    }
  }, 30000);
}

function finishLaunch(failed = false) {
  if (document.documentElement.dataset.bootAssetError === 'true') return;
  document.documentElement.dataset.boot = failed ? 'failed' : 'ready';
  $('#app').inert = false;
  $('#app').hidden = false;
  $('#app').removeAttribute('aria-busy');
  $('#tabbar').inert = failed;
  $('#tabbar').hidden = failed;
  const launch = $('#launch-screen');
  if (launch) {
    launch.inert = true;
    launch.setAttribute('aria-hidden', 'true');
    Promise.allSettled((launch.getAnimations?.() || []).map(animation => animation.finished)).then(() => { launch.hidden = true; });
  }
  document.dispatchEvent(new Event('reawaken-boot-complete'));
}

async function init() {
  if (document.documentElement.dataset.bootAssetError === 'true') return;
  try {
    await loadAll();
    await loadRoutine();
    await loadTrainingPreferences();
    state.multimediaAudio = (await db.getMeta('multimediaAudio')) === true;
    applyTheme((await db.getMeta('theme')) || 'auto');
    confirmedTheme = state.theme;
    renderHome();
    bindGlobal();
    finishLaunch();
    await processAutoFinish();
  } catch (error) {
    console.error('No se pudo iniciar la vista con los datos locales.', error);
    $('#app').innerHTML = '<section class="page startup-error"><div class="notice warn" role="alert"><h1>No pudimos abrir tus datos</h1><p>No se borró el almacenamiento. No iniciaremos una configuración nueva sobre tus registros.</p></div><button class="btn btn-primary" id="startup-retry">Reintentar</button></section>';
    $('#tabbar').inert = true;
    $('#startup-retry').onclick = () => window.location.reload();
    finishLaunch(true);
    return;
  }
  requestPersistence().catch(error => console.warn('No se pudo solicitar almacenamiento persistente.', error));
  checkBackupReminder().catch(error => console.warn('No se pudo comprobar el recordatorio de respaldo.', error));

  sync.loadConfig().then(backupAndRefresh).catch(error => {
    console.warn('No se pudo preparar la sincronización.', error);
    toast('No se pudo preparar la nube. Tus registros locales se conservan; revisa Ajustes.');
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(watchAppUpdates).catch(error => {
      console.warn('No se pudieron preparar los archivos sin conexión.', error);
      $('#update-status').textContent = 'No se pudo preparar la actualización offline. Conecta y vuelve a intentarlo.';
    });
  }
}

let appUpdateRegistration = null;
let appUpdateCheck = null;
let applyingAppUpdate = false;
let appReloadReady = false;
let appUpdateDeadline;

function canApplyAppUpdate() {
  return document.documentElement.dataset.boot === 'ready' && !state.session && !state.draft && !state.edDirty && !state.rest.id && state.sessionSaveStatus === 'saved' && !$('#sheet-backdrop').classList.contains('show');
}

const appInitiallyControlled = !!navigator.serviceWorker?.controller;

function showAppUpdate(message = 'Nueva versión disponible') {
  let notice = $('#app-update');
  if (!notice) {
    notice = document.createElement('section');
    notice.id = 'app-update';
    notice.className = 'app-update';
    notice.setAttribute('aria-live', 'polite');
    document.body.append(notice);
  }
  notice.innerHTML = `<span class="app-update-icon" aria-hidden="true">${ED_ICON.restore}</span><p>${esc(message)}</p><button type="button" class="app-update-action" id="app-update-apply">Actualizar</button><button type="button" class="app-update-close" id="app-update-later" aria-label="Más tarde" title="Más tarde">×</button>`;
  notice.hidden = false;
  $('#app-update-later').onclick = () => { notice.hidden = true; };
  $('#app-update-apply').onclick = () => {
    if (!canApplyAppUpdate()) { showAppUpdate('Termina el entrenamiento y cierra la edición antes de actualizar.'); return; }
    if (appReloadReady) { window.location.reload(); return; }
    const worker = appUpdateRegistration?.waiting;
    if (!worker) { notice.hidden = true; void checkForUpdate(); return; }
    applyingAppUpdate = true;
    $('#app-update-apply').disabled = true;
    appUpdateDeadline = setTimeout(() => {
      applyingAppUpdate = false;
      showAppUpdate('No se pudo actualizar. Vuelve a intentarlo.');
    }, 15000);
    worker.postMessage({type:'SKIP_WAITING'});
  };
}

function watchAppUpdates(registration) {
  appUpdateRegistration = registration;
  let controlled = appInitiallyControlled;
  const offer = () => {
    if (navigator.serviceWorker.controller && registration.waiting) {
      $('#update-status').textContent = 'Nueva versión disponible';
      showAppUpdate();
    }
  };
  const watchInstalling = () => {
    const worker = registration.installing;
    worker?.addEventListener('statechange', () => { if (worker.state === 'installed') offer(); });
  };
  offer();
  watchInstalling();
  registration.addEventListener('updatefound', watchInstalling);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!controlled) { controlled = true; return; }
    appReloadReady = true;
    clearTimeout(appUpdateDeadline);
    const accepted = applyingAppUpdate;
    applyingAppUpdate = false;
    if (accepted && canApplyAppUpdate()) window.location.reload();
    else showAppUpdate();
  });
  addEventListener('online', () => void checkForUpdate(false));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void checkForUpdate(false); });
  void checkForUpdate(false);
}

async function checkForUpdate(manual = true) {
  const button = $('#btn-check-update');
  const label = $('#update-status');
  if (manual && state.session) {
    label.textContent = 'Termina el entrenamiento antes de actualizar.';
    return;
  }
  if (appUpdateCheck) return appUpdateCheck;
  if (!navigator.onLine) {
    if (manual) label.textContent = 'Sin conexión. Tus datos siguen guardados aquí.';
    return;
  }
  if (!appUpdateRegistration) {
    if (manual) label.textContent = 'Los archivos offline aún no están listos. Vuelve a intentarlo.';
    return;
  }
  button.disabled = true;
  if (manual) label.textContent = 'Comprobando versión…';
  appUpdateCheck = appUpdateRegistration.update().then(() => {
    if (appUpdateRegistration.waiting || appReloadReady) {
      label.textContent = 'Nueva versión disponible';
      if (!applyingAppUpdate) showAppUpdate();
    } else if (manual) {
      label.textContent = appUpdateRegistration.installing ? 'Preparando actualización…' : `Versión ${APP_VERSION} instalada`;
    }
  }).catch(() => {
    if (manual) label.textContent = 'No se pudo buscar la actualización. Vuelve a intentarlo.';
  }).finally(() => {
    appUpdateCheck = null;
    button.disabled = false;
  });
  return appUpdateCheck;
}

init();
