import anatomy from './vendor/anatomy/body-3.2.0.js';

export const MUSCLE_GROUPS = {
  chest: 'Pecho', back: 'Espalda', shoulders: 'Hombros', biceps: 'Bíceps',
  triceps: 'Tríceps', core: 'Abdomen', quads: 'Cuádriceps', hamstrings: 'Isquios',
  glutes: 'Glúteos', adductors: 'Aductores', calves: 'Pantorrillas',
  full: 'Cuerpo completo', cardio: 'Cardio', none: 'Sin asignar'
};

const rules = [
  ['full', /\b(burpees?|thrusters?|battle ropes?)\b/],
  ['core', /\b(plancha|plank|abdominal(?:es)?|abs|tijeras|in and outs|toque de talones|toque punta de pies|dead bug|russian twist|slam ball lateral|side swing|crunch(?:es)?)\b/],
  ['cardio', /\b(caminadora|escaleras|eliptica|treadmill|bicicleta estatica|stationary bike|running|correr)\b/],
  ['triceps', /\b(triceps|tricep|pushdown|press cerrado)\b/], ['biceps', /\b(biceps|bicep|curl (?:de )?martillo|hammer curl)\b/],
  ['hamstrings', /\b(rumano|romanian|rdl|curl femoral|curl de piernas|leg curl|flexion de rodilla)\b/],
  ['glutes', /\b(hip thrust|gluteo|gluteos|glute bridge|abduccion|peso muerto sumo|sumo deadlift|swing)\b/],
  ['adductors', /\b(aductor|aductores|aduccion)\b/],
  ['calves', /\b(pantorrilla|pantorrillas|gemelos|calf)\b/],
  ['shoulders', /\b(hombro|hombros|press militar|press arnold|arnold press|shoulder|overhead press|lateral raise|face pull)\b/],
  ['chest', /\b(pecho|press (?:de )?banca|bench press|pectoral|aperturas|pe[ck]k? fly|pec deck|chest fly|push ups?|flexiones)\b/],
  ['back', /\b(dominadas|jalon|remo|pull ups?|chin ups?|lat pulldown|rows?)\b/],
  ['quads', /\b(sentadillas?|squats?|prensa|leg press|extension de rodilla|leg extension|desplantes?|zancadas?|lunges?|step ups?|tuck jumps)\b/]
];

const normalizedName = name => String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[-_]/g, ' ').replace(/\s+/g, ' ');

const secondaryRules = [
  ['glutes', /\b(sentadillas?|squats?|prensa|leg press|desplantes?|zancadas?|lunges?|step ups?|rumano|romanian|rdl)\b/],
  ['hamstrings', /\b(peso muerto sumo|sumo deadlift|swing)\b/],
  ['chest', /\b(press cerrado|puente de gluteo con press)\b/],
  ['shoulders', /\b(russian twist.*press)\b/],
  ['core', /\b(copenhague|copenhagen|rotacion de torso)\b/]
];

export function exerciseFocus(movement) {
  if (Object.hasOwn(MUSCLE_GROUPS, movement.muscleGroup || '')) return movement.muscleGroup;
  const name = normalizedName(movement.name);
  return rules.find(([, pattern]) => pattern.test(name))?.[0] || 'none';
}

export function exerciseGroups(movement) {
  const primary = exerciseFocus(movement);
  if (Object.hasOwn(MUSCLE_GROUPS, movement.muscleGroup || '') || ['none', 'cardio', 'full'].includes(primary)) return [primary];
  const name = normalizedName(movement.name);
  return [...new Set([primary, ...secondaryRules.filter(([, pattern]) => pattern.test(name)).map(([group]) => group)])];
}

export function imageSearchUrl(name) {
  const url = new URL('https://www.google.com/search');
  url.searchParams.set('tbm', 'isch');
  url.searchParams.set('q', `${name} ejercicio ilustración técnica`);
  return url.href;
}

export function dayFocus(day) {
  const counts = new Map();
  for (const block of day.blocks) for (const movement of block.movements) {
    for (const group of exerciseGroups(movement)) {
      if (group !== 'none' && group !== 'cardio') counts.set(group, (counts.get(group) || 0) + block.sets);
    }
  }
  if (counts.has('full')) return ['full'];
  return [...counts].sort((first, second) => second[1] - first[1]).map(([group]) => group);
}

const atlasGroups = {
  chest: 'chest', deltoids: 'shoulders', biceps: 'biceps', triceps: 'triceps',
  abs: 'core', obliques: 'core', trapezius: 'back', 'upper-back': 'back', 'lower-back': 'back',
  quadriceps: 'quads', hamstring: 'hamstrings', adductors: 'adductors', gluteal: 'glutes', calves: 'calves'
};

export function muscleAtlas(groups) {
  const active = new Set(Array.isArray(groups) ? groups : [groups]);
  const figure = view => Object.entries(view).map(([part, path]) => {
    const group = atlasGroups[part];
    if (!group) return `<path class="atlas-neutral" d="${path}"/>`;
    const highlighted = active.has(group) || active.has('full');
    return `<path data-region="${group}" class="anatomy-region${highlighted ? ' active' : ''}" d="${path}"/>`;
  }).join('');
  const labels = [...active].filter(group => Object.hasOwn(MUSCLE_GROUPS, group)).map(group => MUSCLE_GROUPS[group]).join(', ');
  return `<svg class="muscle-atlas" viewBox="0 0 260 270" role="img" aria-label="Mapa muscular orientativo, frente y espalda${labels ? `. Zonas destacadas: ${labels}` : ''}">
    <g transform="translate(-5 -14) scale(.19)">${figure(anatomy.front)}</g>
    <g transform="translate(-11 -14) scale(.19)">${figure(anatomy.back)}</g>
    <text class="atlas-view-label" x="64" y="260" text-anchor="middle">Frente</text>
    <text class="atlas-view-label" x="195" y="260" text-anchor="middle">Espalda</text>
  </svg>`;
}