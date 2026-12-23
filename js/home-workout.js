const groups = {
  warm: [
    ['Círculos de hombros', 'shoulders', '6 por sentido', 'Eleva los hombros y dibuja círculos lentos sin mover la cabeza.'],
    ['Aperturas de brazos', 'chest', '8', 'Abre los brazos a la altura del pecho y vuelve a abrazarte sin rebotes.'],
    ['Alcances al frente', 'shoulders', '6 por lado', 'Estira un brazo y luego el otro, sin girar los pies ni inclinarte.'],
    ['Círculos de brazos', 'shoulders', '6 por sentido', 'Abre los brazos por debajo de los hombros y dibuja círculos pequeños.']
  ],
  posture: [
    ['Retracción de escápulas', 'back', '8', 'Lleva los hombros atrás y abajo. Junta suavemente los omóplatos dos segundos y suelta.'],
    ['Remo de pie sin peso', 'back', '8', 'Desde los brazos extendidos, tira de los codos hacia las costillas y vuelve despacio.'],
    ['Apertura en W', 'back', '6', 'Dobla los codos a los lados y abre los antebrazos sin arquear la espalda.'],
    ['Jalón de brazos sin peso', 'back', '8', 'Eleva los brazos hasta donde sea cómodo y baja los codos hacia los costados.']
  ],
  trunk: [
    ['Inclinación lateral de pie', 'core', '3 por lado', 'Desliza una mano hacia el costado del muslo y vuelve al centro. Mantén la pelvis quieta.'],
    ['Activación abdominal de pie', 'core', '20 s', 'Al exhalar, tensa suavemente el abdomen. Sigue respirando con los hombros sueltos.', 20],
    ['Alcance vertical alterno', 'core', '5 por lado', 'Alarga un brazo hacia arriba sin levantar los talones ni arquear la espalda.'],
    ['Extensión de brazos al frente', 'core', '8', 'Junta ambas manos frente al pecho. Extiende y recoge los brazos manteniendo el tronco firme.']
  ],
  stable: [
    ['Contracción de glúteos de pie', 'glutes', '6', 'Reparte el peso entre ambos pies. Aprieta los glúteos tres segundos y relaja.'],
    ['Presión de palmas', 'chest', '5', 'Junta las palmas frente al pecho. Presiona suave tres segundos y suelta sin contener el aire.'],
    ['Curl de bíceps con resistencia manual', 'biceps', '5 por lado', 'Deja el codo junto al cuerpo. Flexiona el brazo mientras la otra mano ofrece resistencia suave.'],
    ['Extensión de tríceps con resistencia manual', 'triceps', '5 por lado', 'Con el codo pegado al cuerpo, estira el brazo hacia abajo contra la otra palma. No bloquees el codo.']
  ],
  push: [
    ['Lagartija con toque de hombros', 'full', '4', 'En plancha, separa los pies y activa abdomen y glúteos. Haz una lagartija y al subir toca el hombro contrario. Alterna la mano sin girar la cadera.'],
    ['Lagartija clásica', 'chest', '5', 'Apoya manos y puntas de los pies. Baja el pecho con los codos en diagonal y empuja manteniendo el cuerpo recto.'],
    ['Lagartija corta', 'chest', '5', 'En plancha alta, dobla un poco los codos y vuelve a empujar. Baja solo hasta donde controles la postura.'],
    ['Lagartija escapular', 'back', '6', 'Desde plancha alta, mantén los brazos rectos. Junta ligeramente los omóplatos y empuja el suelo para separarlos.']
  ],
  plank: [
    ['Plancha alta', 'core', '10 s', 'Manos bajo los hombros, pies separados y abdomen firme. Mantén la espalda recta y respira.', 10],
    ['Toques de hombro en plancha', 'core', '3 por lado', 'En plancha alta con pies separados, toca despacio el hombro opuesto sin balancearte.'],
    ['Plancha con paso lateral', 'core', '3 por lado', 'Desde plancha alta, abre un pie al lado y regresa. Alterna sin saltar.'],
    ['Plancha con balanceo', 'core', '5', 'Sobre las manos y puntas de los pies, desplázate unos centímetros adelante y atrás en bloque.']
  ],
  feet: [
    ['Elevación de talones', 'calves', '6', 'Con los pies separados al ancho de caderas, levanta ambos talones un poco y baja despacio.'],
    ['Elevación de puntas', 'calves', '5', 'Mantén los dos talones apoyados y eleva ligeramente las puntas sin inclinarte atrás.'],
    ['Bisagra de cadera', 'hamstrings', '6', 'Rodillas relajadas, lleva la cadera atrás con la espalda recta y vuelve apretando los glúteos.'],
    ['Activación del arco del pie', 'calves', '5', 'Acerca suavemente la base de los dedos al talón sin encogerlos. Relaja.']
  ],
  hip: [
    ['Toque lateral de punta', 'glutes', '5 por lado', 'Toca el suelo a un lado con la punta del pie y vuelve al centro sin inclinarte.'],
    ['Extensión de cadera de pie', 'glutes', '5 por lado', 'Lleva la punta del pie atrás rozando el suelo. Aprieta el glúteo sin arquear la espalda.'],
    ['Toque de punta en diagonal', 'glutes', '5 por lado', 'Desliza la punta en diagonal atrás y regresa sin girar la rodilla.'],
    ['Sentadilla corta', 'quads', '5', 'Con los pies separados, lleva la cadera un poco atrás y baja apenas. Alinea las rodillas con los pies y vuelve despacio.']
  ],
  jump: [
    ['Saltitos en el sitio', 'calves', '5', 'Despega ambos pies apenas del suelo. Amortigua al caer y recupera el equilibrio entre saltos.'],
    ['Jumping jacks', 'cardio', '5', 'Con un salto pequeño separa los pies y abre los brazos. Vuelve con otro salto suave.'],
    ['Salto de cuerda sin cuerda', 'cardio', '5', 'Haz saltos bajos con los dos pies juntos mientras giras las muñecas. Aterriza suavemente.'],
    ['Salto con alcance vertical', 'full', '4', 'Eleva ambos brazos con un salto pequeño. Aterriza sobre ambos pies y haz una pausa antes de repetir.']
  ],
  pulse: [
    ['Marcha suave en el sitio', 'cardio', '30 s', 'Alterna pasos bajos y acompaña con los brazos a un ritmo que te permita conversar.', 30],
    ['Pasos laterales cortos', 'cardio', '20 s', 'Da un paso pequeño al lado, acerca el otro pie y cambia de dirección sin saltar.', 20],
    ['Talones alternos al frente', 'cardio', '20 s', 'Toca delante con un talón y regresa. Alterna los lados sin inclinarte hacia atrás.', 20],
    ['Paso abierto sin salto', 'cardio', '20 s', 'Abre un pie al lado mientras elevas los brazos y regresa. Alterna sin rebotes.', 20]
  ]
};

const optionalMoves = {
  push: ['Lagartija Mike Tyson', 'full', '3', 'En plancha alta, apoya las puntas de los pies sobre suelo antideslizante. Flexiona las rodillas y lleva la cadera atrás sin forzar. Desplázate al frente, baja el pecho y empuja para volver atrás. Acorta el recorrido; si molesta la rodilla, detente.'],
  plank: ['Mountain climbers', 'core', '15 s', 'Manos bajo los hombros y cadera estable. Acerca una rodilla al pecho hasta donde sea cómodo, devuelve el pie al suelo y alterna despacio, sin saltar.', 15]
};

export const homeModes = {
  gentle: ['Activación suave', 'warm', 'posture', 'trunk', 'stable'],
  body: ['Calistenia · Cuerpo completo', 'push', 'plank', 'feet', 'posture', 'warm', 'hip', 'stable', 'trunk'],
  legs: ['Piernas y glúteos', 'hip', 'feet', 'pulse', 'trunk'],
  cardio: ['Cardio sin saltos', 'pulse', 'warm', 'pulse', 'posture', 'pulse', 'trunk', 'warm', 'pulse', 'feet', 'posture', 'warm', 'trunk'],
  jumps: ['Cardio con saltos', 'jump', 'pulse', 'warm', 'trunk', 'pulse', 'feet', 'posture', 'warm', 'pulse', 'trunk', 'warm', 'pulse']
};

export function homePlan(mode, variation, count) {
  const [title, ...pattern] = homeModes[mode];
  const slots = Array.from({ length: count }, (_, index) => pattern[index % pattern.length]);
  if (mode === 'jumps' && count > 1) slots.splice(Math.min(2, count - 1), 0, slots.shift());
  const choices = slots.map(key => optionalMoves[key] ? [...groups[key], optionalMoves[key]] : groups[key]);
  const moves = slots.map((key, index) => {
    const pool = groups[key];
    const offset = slots.slice(0, index).filter(previous => previous === key).length;
    return pool[(variation + offset) % pool.length];
  });
  return { title, equipment: 'Sin equipo', moves, choices };
}