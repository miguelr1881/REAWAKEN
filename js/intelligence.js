import { exerciseGroups } from './exercise-info.js';
import { sessionDuration, localDay } from './progress.js';

export const normalizeExercise = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const exerciseNames = new Map();
for (const [name, ...aliases] of [
  ['Peso muerto rumano', 'Peso muerto romano', 'Romanian deadlift', 'Romanian deadlifts', 'RDL', 'RDL (Romanian Deadlift)'],
  ['Sentadilla búlgara', 'Sentadillas búlgaras', 'Sentadilla búlgaras', 'Bulgarian split squat', 'Bulgarian split squats'],
  ['Extensión de rodilla', 'Extensiones de rodilla', 'Leg extension', 'Leg extensions'],
  ['Hip thrust', 'Hip trusth', 'Hip thrusts'],
  ['Hip thrust unilateral', 'Hip trusth individual', 'Hip thrust individual', 'Single leg hip thrust', 'Single-leg hip thrust', 'Hip thrust unipodal', 'Single Leg Hip Thrust/ Hip Thrust Unipodal'],
  ['Press de banca con mancuernas', 'DB bench press', 'Dumbbell bench press', 'DB press de banca', 'DB Bench Press/ DB Press de Banca', 'Press plano mancuernas', 'Press plano con mancuernas', 'Press plano con mancuerna', 'Press de pecho con mancuernas'],
  ['Press de banca con barra', 'Barbell bench press', 'Press plano con barra'],
  ['Press inclinado con barra', 'Press inclinado barra', 'Incline barbell bench press'],
  ['Press militar con mancuernas', 'DB press militar', 'Dumbbell military press'],
  ['Flexiones', 'Push ups', 'Push-ups', 'Push up', 'Push-up', 'Lagartijas'],
  ['Flexiones cerradas', 'Push ups cerradas', 'Pushups cerradas', 'Close grip push-ups'],
  ['Flexiones con rotación', 'Push up w/ rotation'],
  ['Extensión de tríceps con cuerda', 'Rope tricep extensions', 'Rope triceps extensions', 'Pushdown con cuerda'],
  ['Remo con barra', 'Barbell row'],
  ['Remo abierto con mancuerna', 'DB wide row'],
  ['Remo renegado', 'Renegade row', 'Plank row'],
  ['Remo inclinado', 'Bent over row', 'Bent-over row'],
  ['Remo horizontal con agarre neutro', 'Horizontal neutral grip row'],
  ['Jalón con agarre neutro', 'Neutral grip pulldown', 'Jalón agarre neutro'],
  ['Peso muerto', 'Deadlift', 'Deadlift/Peso muerto'],
  ['Peso muerto con déficit', 'Deficit deadlift'],
  ['Peso muerto con kettlebell', 'KB deadlift', 'Kettlebell deadlift'],
  ['Peso muerto a una pierna', 'Peso muerto individual', 'Single leg deadlift'],
  ['Peso muerto rumano a una pierna con landmine', 'Single leg landmine RDL'],
  ['Bisagra de cadera con apoyo posterior', 'Kickstand hinge'],
  ['Sentadilla trasera con barra', 'Back squat', 'Barbell back squat'],
  ['Sentadilla al cajón', 'Box squat'],
  ['Sentadilla frontal con kettlebell', 'KB front squat'],
  ['Sentadilla goblet', 'Goblet squat'],
  ['Sentadilla sin peso', 'Bodyweight squat', 'Body weight squat'],
  ['Prensa', 'Leg press', 'Prensa de piernas', 'Prensa de pierna'],
  ['Sentadilla hack', 'Hack squat'],
  ['Step-up', 'Step up'],
  ['Plancha', 'Plancha frontal', 'Plank hold', 'Plank'],
  ['Hollow hold', 'Hollow body hold'],
  ['Bicicleta de aire', 'Assault bike', 'Air bike'],
  ['Burpee', 'Burpees'],
  ['Crunch', 'Standard crunch'],
  ['Abducción en máquina', 'Abductor en máquina', 'Abductores en máquina'],
  ['Curl femoral en máquina', 'Machine leg curl'],
  ['Aductores en máquina', 'Adductor maquina', 'Aductores maquina', 'Aducción en máquina', 'Aductor en máquina'],
  ['Elevación de talones de pie', 'Standing calf raises', 'Elevación de pantorrilla de pie'],
  ['Elevación de talones sentado', 'Seated calf raises', 'Elevación de pantorrilla sentado'],
  ['Zancadas caminando', 'Walking lunges'],
  ['Zancadas laterales', 'Lateral lunges'],
  ['Zancada isométrica', 'Estocada isométrica', 'Isometric split squat', 'Isometric Split Squat/ Estocada Isométrica'],
  ['Zancada inversa con barra', 'Reverse barbell lunge'],
  ['Zancada con pie delantero elevado', 'Front foot elevated split squat'],
  ['Plancha Copenhagen', 'Copenhagen side plank'],
  ['Rotación con landmine', 'Landmine rotation'],
  ['Rotación de tronco en polea', 'Cable trunk rotations', 'Rotaciones con polea'],
  ['Plancha arriba y abajo', 'Plank up downs'],
  ['Elevación de piernas', 'Leg raises'],
  ['Elevación de rodillas colgado', 'Hanging knee tucks'],
  ['Giros rusos con peso', 'Weighted Russian twists'],
  ['Salto horizontal', 'Broad jumps', 'Broad jump'],
  ['Saltos de tobillo', 'Pogo jumps', 'Pogos', 'Pogo hops'],
  ['Salto vertical con contramovimiento', 'Countermovement jump', 'CMJ'],
  ['Saltos laterales sobre línea', 'Lateral line hops'],
  ['Salto de patinador', 'Skater jumps', 'Skater jump'],
  ['Salto con rodillas al pecho', 'Tuck jumps', 'Tuck jump'],
  ['Salto al cajón', 'Box jump'],
  ['Zancadas con salto', 'Jump split squats'],
  ['Movilidad de cadera 90/90', '90/90 hip mobility'],
  ['Pancake asistido con banda', 'Band assisted pancake drill'],
  ['Dorsiflexión de tobillo en plano inclinado', 'Ankle dorsiflexion on an incline'],
  ['Peso muerto rumano a una pierna', 'Single-leg RDL', 'Single leg RDL', 'Single leg Romanian deadlift'],
  ['Curl femoral sentado', 'Curl de piernas sentado', 'Seated leg curl', 'Seated leg curls'],
  ['Curl femoral acostado', 'Curl de piernas acostado', 'Lying leg curl', 'Lying leg curls'],
  ['Elevación lateral', 'Elevaciones laterales', 'Elevacion laterales', 'Lateral raise', 'Lateral raises', 'Elevación lateral hombros'],
  ['Elevación frontal', 'Elevaciones frontales', 'Front raise', 'Front raises'],
  ['Face pull', 'Face pulls'],
  ['Fondos asistidos', 'Assisted dips'],
  ['Dominadas asistidas', 'Assisted pull-ups', 'Assisted pull ups'],
  ['Dominadas', 'Pull-ups', 'Pull ups', 'Pull-up', 'Pull up'],
  ['Dominadas supinas', 'Chin-ups', 'Chin ups', 'Chin-up', 'Chin up']
]) {
  const group = { name, aliases: [name, ...aliases].map(normalizeExercise) };
  for (const alias of group.aliases) exerciseNames.set(alias, group);
}

export function canonicalExerciseName(name) {
  return exerciseNames.get(normalizeExercise(name))?.name || name;
}

export function exerciseNameKey(name) {
  const key = normalizeExercise(name);
  return exerciseNames.get(key)?.aliases[0] || key;
}

export function exerciseAliases(name) {
  const key = normalizeExercise(name);
  return exerciseNames.get(key)?.aliases || [key];
}

const checkEquipment = new Map([
  ['dominadas', ['barra fija', 'peso corporal']],
  ['plancha copenhagen', ['banco', 'peso corporal']],
  ['caminadora', ['caminadora', 'cardio']],
  ['escaleras', ['escaleras', 'cardio']]
]);

export function equipmentAliases(movement) {
  const equipment = normalizeExercise(movement.equipment);
  const aliases = movement.kind === 'check' && checkEquipment.get(exerciseNameKey(movement.name));
  return aliases && aliases.includes(equipment) ? aliases : [equipment];
}

export function matchesExerciseName(name, query) {
  const key = normalizeExercise(name);
  return key.includes(query) || Boolean(exerciseNames.get(key)?.aliases.some(alias => alias.includes(query)));
}
const isRecorded = value => value === true || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)) && Number(value) >= 0);
const median = values => { const sorted = [...values].sort((first, second) => first - second); const middle = Math.floor(sorted.length / 2); return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2; };

export function repPrescription(movement) {
  if (movement.kind !== 'weight' || movement.timer) return null;
  const match = String(movement.reps).trim().match(/^(\d{1,2})(?:\s*(?:-|a)\s*(\d{1,2}))?$/i);
  if (!match) return null;
  const min = Number(match[1]), max = Number(match[2] || match[1]);
  return min >= 1 && max >= min && max <= 99 ? { min, max } : null;
}

export function repTarget(movement) {
  if (/fallo|lentas|rapidas|mant|tramo|parcial|isometr|bajando|simultaneo|\+/.test(normalizeExercise(`${movement.name} ${movement.note || ''}`))) return null;
  const target = repPrescription(movement);
  return target?.max <= 30 ? target : null;
}

export function assisted(movement) { return /asistid|\bassisted\b/.test(exerciseNameKey(movement.name)); }

export function machineAlternative(movement) {
  const name = normalizeExercise(movement.name);
  const machines = [
    [/extension de rodilla|leg extension/, 'Otra extensión de rodilla sentada', 'Mismo apoyo, recorrido y posición del rodillo.'],
    [/aductor.*maquina|aduccion.*maquina/, 'Otra máquina de aductores sentada', 'Misma posición sentada y recorrido de cierre.'],
    [/curl de piernas sentado|curl femoral sentado/, 'Otro curl femoral sentado', 'Mantén la posición sentada; no equivale al curl acostado.'],
    [/curl.*(?:acostado|tumbado)|lying leg curl/, 'Otro curl femoral acostado', 'Mismo apoyo acostado y recorrido; no equivale al sentado.'],
    [/abductor.*maquina|abduccion.*maquina/, 'Otra máquina de abductores sentada', 'Mismo apoyo y recorrido de apertura.'],
    [/press.*pecho.*maquina|chest press/, 'Otra máquina de press de pecho del mismo tipo', 'Mismo ángulo, agarre y trayectoria. No trasladar la carga.'],
    [/press.*hombro.*maquina|shoulder press.*machine/, 'Otra máquina de press de hombros', 'Mismo respaldo, agarre y trayectoria.'],
    [/pec deck|peck fly|apertura.*maquina/, 'Otra máquina de aperturas del mismo tipo', 'Mismo apoyo de brazos y recorrido.'],
    [/jalon convergente/, 'Otro jalón convergente', 'Mismo agarre y trayectoria convergente.'],
    [/dominada.*asistid/, 'Otra máquina de dominadas asistidas', 'Mismo agarre y sistema de apoyo. La carga indica ayuda.'],
    [/remo en polea baja/, 'Otra polea baja para remo', 'Mismo agarre, apoyo y trayectoria.'],
    [/extension de triceps en polea/, 'Otra polea alta para tríceps', 'Mismo accesorio, postura y recorrido.'],
    [/patada de gluteo en polea|abduccion en polea/, 'Otra polea baja con tobillera', 'Misma postura, accesorio y recorrido.'],
    [/sentadilla en smith/, 'Otra Smith de la misma inclinación', 'Misma inclinación y posición de pies. La barra puede pesar distinto.'],
    [/^prensa$/, 'Otra prensa del mismo tipo', 'Misma inclinación, apoyo y recorrido; no cambiar horizontal por inclinada.']
  ];
  const found = machines.find(([pattern]) => pattern.test(name));
  return found ? { title: found[1], detail: found[2] } : null;
}

export function setRecord(session, movementId, index) {
  const value = session.entries?.[movementId]?.[index];
  if (typeof value !== 'string' || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) return null;
  const record = session.entries?._training?.sets?.[movementId]?.[index];
  return record && Number(record.load) === Number(value) && isRecorded(value) ? record : null;
}

export function equipmentChoice(session, movement) {
  return session.entries?._training?.choices?.[movement.id] || { variant: 'original', label: 'Habitual', unit: 'escala', step: 0 };
}

export function comparisonKey(movement, choice) {
  return JSON.stringify([exerciseNameKey(movement.name), movement.reps, normalizeExercise(movement.note), choice.variant, normalizeExercise(choice.label), choice.unit, assisted(movement), equipmentAliases(movement)[0]]);
}

export function personalRecordKey(movement, record) {
  const target = repTarget(movement);
  const inRange = target && record.reps >= target.min && record.reps <= target.max;
  return JSON.stringify([comparisonKey(inRange ? { ...movement, reps: String(record.reps) } : movement, record), record.reps]);
}

export function isComparableSetRecord(record) {
  return Boolean(record && Number.isFinite(record.load) && record.load >= 0 &&
    Number.isInteger(record.reps) && record.reps >= 1 && record.reps <= 99 &&
    ['kg', 'lb', 'escala'].includes(record.unit) &&
    ['original', 'alternative'].includes(record.variant) &&
    typeof record.label === 'string' && record.label.trim() !== '');
}

function comparableMovementInDay(day, movement, choice) {
  const key = comparisonKey(movement, choice);
  const matches = (day?.blocks || []).flatMap(block => block.movements
    .filter(original => repTarget(original) && comparisonKey(original, choice) === key)
    .map(original => ({ block, movement: original })));
  return matches.find(item => item.movement.id === movement.id) || (matches.length === 1 ? matches[0] : null);
}

export function personalBestForSet(session, movement, index, sessions, dayFor) {
  if (!repTarget(movement) || assisted(movement)) return null;
  const current = setRecord(session, movement.id, index);
  if (!isComparableSetRecord(current)) return null;
  const key = personalRecordKey(movement, current);
  let best = null;
  for (const previous of sessions) {
    if (previous.id === session.id || previous.deletedAt || !previous.finishedAt ||
        previous.startedAt >= session.startedAt || !previous.routineSnapshot) continue;
    const matches = (dayFor(previous)?.blocks || []).flatMap(block => block.movements
      .filter(original => repTarget(original) && personalRecordKey(original, current) === key)
      .map(original => ({ block, original })));
    if (matches.length > 1 && !matches.some(({ original }) => original.id === movement.id)) continue;
    for (const { block, original } of matches) {
      for (let offset = 0; offset < block.sets; offset++) {
        const record = setRecord(previous, original.id, offset);
        if (!isComparableSetRecord(record) || personalRecordKey(original, record) !== key) continue;
        if (best === null || record.load > best) best = record.load;
      }
    }
  }
  return best;
}

export function trackedSets(sessions, dayFor) {
  const rows = [];
  for (const session of sessions) {
    if (session.deletedAt || !session.finishedAt || session.startedAt > Date.now()) continue;
    const day = dayFor(session);
    if (!day) continue;
    for (const block of day.blocks) for (const movement of block.movements) {
      if (!repTarget(movement)) continue;
      for (let index = 0; index < block.sets; index++) {
        const record = setRecord(session, movement.id, index);
        if (!isComparableSetRecord(record) || record.discomfort) continue;
        rows.push({ ...record, key: comparisonKey(movement, record), movement, session, index });
      }
    }
  }
  return rows;
}

export function nextSetAdvice(session, movement, index, sessions, dayFor) {
  const target = repTarget(movement);
  if (!target) return { text: 'Plan especial del coach', reason: 'Sin ajuste automático de carga.' };
  const choice = equipmentChoice(session, movement);
  const key = comparisonKey(movement, choice);
  const prior = trackedSets(sessions.filter(item => item.id !== session.id && item.startedAt < session.startedAt), dayFor).filter(row => row.key === key).sort((first, second) => second.session.startedAt - first.session.startedAt || second.index - first.index);
  const current = (session.entries?._training?.sets?.[movement.id] || []).slice(0, index).map((_, offset) => {
    const record = setRecord(session, movement.id, offset);
    return record ? { ...record, index: offset } : null;
  }).filter(record => record && (Number.isInteger(record.reps) || record.discomfort) && comparisonKey(movement, record) === key);
  const last = current.at(-1) || prior[0];
  if (last?.discomfort) return { code: 'discomfort', text: 'Detén este ejercicio si hay dolor', reason: 'Sin recomendaciones de carga tras registrar molestia.' };
  if (/\b(?:peso\s+(?:minimo|ligero|no\s+exigente)|sin\s+peso)\b/.test(normalizeExercise(`${movement.name} ${movement.note || ''}`))) {
    return { code: 'coach-load', text: 'Carga indicada por tu coach', reason: 'Este plan limita la carga; no proponemos aumentarla automáticamente.' };
  }
  if (!last) return { text: 'Primera referencia', reason: 'Elige una carga cómoda para este equipo; no copiamos cargas de otras máquinas.' };
  if (last.reps < target.min || last.rir === 0) return {
    direction: 'decrease', text: assisted(movement) ? 'Considera más asistencia' : 'Considera bajar la carga',
    reason: 'La última serie quedó por debajo de las reps previstas o sin margen. Prioriza la técnica.'
  };
  const cycle = session.entries?._cycle?.id || 'legacy';
  const recent = sessions.filter(item => !item.deletedAt && item.finishedAt && item.id !== session.id &&
    item.startedAt < session.startedAt && session.startedAt - item.startedAt <= 42 * 86400000 &&
    (item.entries?._cycle?.id || 'legacy') === cycle)
    .map(item => ({ session: item, ...comparableMovementInDay(dayFor(item), movement, choice) }))
    .filter(item => item.block)
    .sort((first, second) => second.session.startedAt - first.session.startedAt)
    .slice(0, 3);
  const reference = recent[0];
  const referenceLoads = reference ? Array.from({ length: reference.block.sets }, (_, setIndex) => setRecord(reference.session, reference.movement.id, setIndex)?.load) : [];
  const consistent = recent.length === 3 && new Set(recent.map(item => localDay(item.session.startedAt))).size === 3 &&
    session.startedAt - recent[0].session.startedAt <= 14 * 86400000 &&
    recent.every(item => item.block.sets === recent[0].block.sets && Array.from({ length: item.block.sets }, (_, setIndex) => {
      const record = setRecord(item.session, item.movement.id, setIndex);
      return isComparableSetRecord(record) && comparisonKey(item.movement, record) === key && !record.discomfort && record.rir !== 0 &&
        record.reps >= target.max && record.load === referenceLoads[setIndex];
    }).every(Boolean));
  const currentBlock = dayFor(session)?.blocks.find(block => block.movements.some(item => item.id === movement.id));
  if (consistent && currentBlock?.sets === recent[0].block.sets && !current.some(record => record.discomfort || record.load !== referenceLoads[record.index] || record.reps < target.max || record.rir === 0)) return {
    direction: 'increase', text: assisted(movement) ? 'Considera menos asistencia' : 'Considera subir la carga',
    reason: 'Tres sesiones completas con las mismas cargas por serie. Si mantuviste buena técnica, prueba un paso pequeño. Las reps precargadas no miden esfuerzo.'
  };
  return { direction: 'maintain', text: 'Mantén la carga', reason: 'Conserva tu referencia mientras reúnes más sesiones consistentes. Comprueba el equipo y la unidad antes de usar el peso anterior.' };
}

export function muscleContributions(movement) {
  const groups = exerciseGroups(movement).filter(group => !['none', 'full', 'cardio'].includes(group));
  const name = normalizeExercise(movement.name);
  if (groups.includes('chest') && /press|flexion|push up/.test(name)) groups.push('triceps', 'shoulders');
  if (groups.includes('back') && /remo|jalon|dominada/.test(name)) groups.push('biceps');
  if (groups.includes('shoulders') && /press/.test(name)) groups.push('triceps');
  return [...new Set(groups)].map((group, index) => ({ group, share: index ? 0.5 : 1 }));
}

export function recoveryEstimate(sessions, dayFor, now = Date.now()) {
  const muscles = new Map();
  const loadHistory = trackedSets(sessions, dayFor);
  for (const session of sessions) {
    if (session.deletedAt || !session.finishedAt || session.startedAt > now || now - session.startedAt > 14 * 86400000) continue;
    const day = dayFor(session);
    if (!day) continue;
    for (const block of day.blocks) for (const movement of block.movements) {
      if (movement.kind !== 'weight') continue;
      const groups = muscleContributions(movement);
      for (let index = 0; index < block.sets; index++) {
        if (!isRecorded(session.entries?.[movement.id]?.[index])) continue;
        const record = setRecord(session, movement.id, index);
        const at = Number.isFinite(record?.recordedAt) && record.recordedAt >= session.startedAt && record.recordedAt <= session.finishedAt ? record.recordedAt : session.startedAt;
        const hours = Math.max(0, (now - at) / 3600000);
        const effort = record?.rir === 0 ? 1.3 : record?.rir === 1 ? 1.15 : record?.rir >= 3 ? 0.7 : 1;
        const comparable = record && !assisted(movement) ? loadHistory.filter(row => row.session.startedAt < session.startedAt && row.reps === record.reps && row.key === comparisonKey(movement, record)).map(row => row.load).filter(load => load > 0) : [];
        const relativeLoad = comparable.length >= 3 ? Math.min(1.1, Math.max(0.9, record.load / median(comparable))) : 1;
        for (const { group, share } of groups) {
          const value = muscles.get(group) || { group, load: 0, sets: 0, known: 0, latest: 0 };
          value.load += share * effort * relativeLoad * Math.exp(-hours / 36);
          value.sets += share;
          value.known += Number.isInteger(record?.rir) ? share : 0;
          value.latest = Math.max(value.latest, at);
          muscles.set(group, value);
        }
      }
    }
  }
  const declining = new Set(trainingInsights(sessions, dayFor).filter(insight => insight.effortKnown && insight.direction === 'down' && now - insight.sample.at(-1).session.startedAt < 7 * 86400000).flatMap(insight => muscleContributions(insight.sample.at(-1).movement).map(item => item.group)));
  return [...muscles.values()].map(value => {
    const performanceSignal = declining.has(value.group);
    const load = value.load * (performanceSignal ? 1.1 : 1);
    return { ...value, load, performanceSignal, level: load >= 6 ? 'high' : load >= 2 ? 'medium' : 'low', label: load >= 6 ? 'Carga reciente elevada' : load >= 2 ? 'Recuperación en curso' : 'Menor carga reciente', coverage: value.known / value.sets };
  });
}

export function periodBounds(mode, anchor = Date.now()) {
  const start = new Date(anchor); start.setHours(0, 0, 0, 0);
  if (mode === 'week') start.setDate(start.getDate() - (start.getDay() + 6) % 7);
  if (mode === 'month') start.setDate(1);
  const end = new Date(start);
  if (mode === 'month') end.setMonth(end.getMonth() + 1);
  else end.setDate(end.getDate() + (mode === 'week' ? 7 : 1));
  return { start: start.getTime(), end: end.getTime() };
}

export function trainingCoverage(routine, sessions, now = Date.now()) {
  const start = now - 28 * 86400000;
  const groups = new Map();
  let unclassifiedSets = 0, missingSnapshots = 0;
  const accumulate = (day, session = null) => {
    for (const block of day.blocks || []) for (const movement of block.movements || []) {
      if (exerciseGroups(movement).includes('cardio')) continue;
      const count = session ? (session.entries?.[movement.id] || []).slice(0, block.sets).filter(isRecorded).length : block.sets;
      const contributions = muscleContributions(movement);
      if (!contributions.length) { if (session) unclassifiedSets += count; continue; }
      for (const { group, share } of contributions) {
        const totals = groups.get(group) || { group, plannedDirect: 0, plannedSecondary: 0, recordedDirect: 0, recordedSecondary: 0, latest: 0 };
        totals[`${session ? 'recorded' : 'planned'}${share === 1 ? 'Direct' : 'Secondary'}`] += count;
        if (session && count) totals.latest = Math.max(totals.latest, session.startedAt);
        groups.set(group, totals);
      }
    }
  };
  routine.forEach(day => accumulate(day));
  for (const session of sessions) {
    if (session.deletedAt || !session.finishedAt || !Number.isFinite(session.startedAt) || session.startedAt < start || session.startedAt > now) continue;
    if (!session.routineSnapshot) { missingSnapshots++; continue; }
    accumulate(session.routineSnapshot, session);
  }
  return { groups: [...groups.values()], start, end: now, unclassifiedSets, missingSnapshots,
    openSessions: sessions.filter(session => !session.deletedAt && !session.finishedAt && session.startedAt <= now).length };
}

export function periodSummary(sessions, dayFor, bounds, cycleId = null) {
  const selected = sessions.filter(session => session.finishedAt && !session.deletedAt && session.startedAt >= bounds.start && session.startedAt < bounds.end && (!cycleId || (session.entries?._cycle?.id || 'legacy') === cycleId));
  let done = 0, total = 0;
  const groups = new Map();
  for (const session of selected) {
    const day = dayFor(session);
    if (!day) continue;
    for (const block of day.blocks) for (const movement of block.movements) {
      const count = (session.entries[movement.id] || []).slice(0, block.sets).filter(isRecorded).length;
      total += block.sets; done += count;
      if (movement.kind === 'weight') for (const { group, share } of muscleContributions(movement)) groups.set(group, (groups.get(group) || 0) + count * share);
    }
  }
  const weeks = new Map();
  for (const session of selected) {
    const start = periodBounds('week', session.startedAt).start;
    if (!weeks.has(start)) weeks.set(start, { start, days: new Set(), sessions: 0 });
    weeks.get(start).days.add(localDay(session.startedAt));
    weeks.get(start).sessions++;
  }
  return { sessions: selected, weeks: [...weeks.values()].sort((first, second) => first.start - second.start).map(week => ({ ...week, days: week.days.size })), days: new Set(selected.map(session => localDay(session.startedAt))).size, minutes: Math.round(selected.reduce((sum, session) => sum + sessionDuration(session), 0) / 60000), done, total, score: total ? Math.round(done / total * 100) : null, groups: [...groups].sort((first, second) => second[1] - first[1]), approximate: selected.some(session => !session.routineSnapshot) };
}

export function repChanges(sessions, dayFor) {
  const changes = [];
  for (const session of sessions) {
    if (!session.finishedAt || session.deletedAt || session.startedAt > Date.now()) continue;
    for (const block of dayFor(session)?.blocks || []) for (const movement of block.movements) {
      const target = repPrescription(movement);
      if (!target) continue;
      for (let index = 0; index < block.sets; index++) {
        const record = setRecord(session, movement.id, index);
        if (record?.repsSource === 'edited' && Number.isInteger(record.reps) && record.reps >= 1 && record.reps <= 99 && record.reps !== target.max) changes.push({ ...record, movement, session, index });
      }
    }
  }
  return changes;
}

export function weeklyRepAdvice(session, movement, sessions, dayFor, anchor = Date.now()) {
  const target = repTarget(movement);
  if (!target) return null;
  const end = periodBounds('week', anchor).start;
  const previousWeek = new Date(end);
  previousWeek.setDate(previousWeek.getDate() - 7);
  const recentStart = new Date(end);
  recentStart.setDate(recentStart.getDate() - 28);
  const key = comparisonKey(movement, equipmentChoice(session, movement));
  const cycle = session.entries?._cycle?.id || 'legacy';
  const rows = trackedSets(sessions, dayFor).filter(row => row.session.id !== session.id && row.session.startedAt >= recentStart.getTime() && row.session.startedAt < end && row.key === key && (row.session.entries?._cycle?.id || 'legacy') === cycle);
  const edited = rows.filter(row => row.repsSource === 'edited' && (row.reps < target.min || row.reps > target.max));
  if (!edited.some(row => row.session.startedAt >= previousWeek.getTime()) || new Set(edited.map(row => localDay(row.session.startedAt))).size < 2 || edited.length <= rows.length / 2) return null;
  const reps = median(edited.map(row => row.reps));
  if (reps >= target.min && reps <= target.max) return null;
  return { reps, days: new Set(edited.map(row => localDay(row.session.startedAt))).size, text: `En las semanas recientes registraste habitualmente ${reps} reps frente a ${movement.reps} del plan. Considera revisar ese objetivo con tu coach; el plan sigue igual.` };
}

export function trainingInsights(sessions, dayFor, { includeRecent = false } = {}) {
  const buckets = new Map();
  for (const row of trackedSets(sessions, dayFor)) {
    if (row.index !== 0 || row.load <= 0 || assisted(row.movement) || !row.session.routineSnapshot) continue;
    const basis = Number.isInteger(row.rir) ? `effort-${row.rir}` : ['plan', 'edited'].includes(row.repsSource) ? row.repsSource : null;
    if (!basis) continue;
    const key = JSON.stringify([row.key, row.reps, basis, row.session.entries?._cycle?.id || 'legacy']);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(row);
  }
  const insights = [];
  for (const [key, rows] of buckets) {
    const byDay = new Map();
    for (const row of [...rows].sort((first, second) => first.session.startedAt - second.session.startedAt)) byDay.set(localDay(row.session.startedAt), row);
    const recent = [...byDay.values()].slice(-6);
    if (recent.length < 2) continue;
    const enough = recent.length === 6 && recent.at(-1).session.startedAt - recent[0].session.startedAt >= 14 * 86400000;
    const before = enough ? median(recent.slice(0, 3).map(row => row.load)) : null;
    const after = enough ? median(recent.slice(3).map(row => row.load)) : null;
    const delta = enough ? (after / before - 1) * 100 : 0;
    const separated = enough && (delta > 0 ? Math.min(...recent.slice(3).map(row => row.load)) > Math.max(...recent.slice(0, 3).map(row => row.load)) : Math.max(...recent.slice(3).map(row => row.load)) < Math.min(...recent.slice(0, 3).map(row => row.load)));
    const sustained = enough && Math.abs(delta) >= 5 && separated;
    if (!sustained && !includeRecent) continue;
    const stable = enough && recent.every(row => row.load === recent[0].load);
    const sample = sustained || stable ? recent : recent.slice(-2);
    const latest = sample.at(-1);
    const effortKnown = Number.isInteger(latest.rir);
    const repsLabel = effortKnown ? `${latest.reps} reps y el mismo margen reportado` : `${latest.reps} reps ${latest.repsSource === 'plan' ? 'precargadas del plan' : 'ajustadas en el registro'}`;
    const effortDetail = effortKnown ? `${latest.rir === 3 ? '3+' : latest.rir} reps en reserva.` : 'Sin esfuerzo registrado: este cambio de carga no demuestra una mejora ni una pérdida de fuerza.';
    const difference = sustained ? delta : latest.load - sample[0].load;
    const text = sustained ? `La carga mediana registrada pasó de ${before} a ${after}, con ${repsLabel}.`
      : stable ? `Registraste ${latest.load} con ${repsLabel} en las últimas seis sesiones comparables.`
      : `Últimas dos sesiones: ${sample[0].load} → ${latest.load}, con ${repsLabel}.`;
    const scope = sustained ? 'Primera serie del ejercicio: tres sesiones anteriores frente a tres recientes.'
      : stable ? 'Primera serie, seis fechas distintas. Una carga constante no indica estancamiento ni un aumento de fuerza.'
      : 'Comparación puntual de la primera serie, no una tendencia sostenida.';
    insights.push({ id: key, title: latest.movement.name, text, detail: `${latest.label} · ${effortDetail} ${scope} Observación, no prueba de causa ni medida de fuerza máxima.`, sample, effortKnown, kind: sustained ? 'trend' : stable ? 'stable' : 'recent', label: sustained ? 'Cambio sostenido' : stable ? 'Carga estable' : 'Comparación reciente', direction: difference > 0 ? 'up' : difference < 0 ? 'down' : 'stable' });
  }
  const used = new Set();
  return insights.sort((first, second) => second.sample.at(-1).session.startedAt - first.sample.at(-1).session.startedAt || Number(second.kind === 'trend') - Number(first.kind === 'trend')).filter(insight => {
    const name = normalizeExercise(insight.title);
    if (used.has(name)) return false;
    used.add(name);
    return true;
  }).slice(0, 3);
}