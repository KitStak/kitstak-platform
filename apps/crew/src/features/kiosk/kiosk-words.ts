/**
 * Every word on the kiosk and the phone clock, in English and Spanish (docs/crew/SPEC.md 6.2, 6.3).
 * Plain words, short sentences, no dashes (the copy rule covers the Spanish too). Pure module.
 */
export type Lang = 'en' | 'es';

export interface Words {
  readonly scanOrType: string;
  readonly typeNumber: string;
  readonly scanBadge: string;
  readonly typeNumberInstead: string;
  readonly useCamera: string;
  readonly typePin: string;
  readonly next: string;
  readonly back: string;
  readonly clear: string;
  readonly cancel: string;
  readonly hi: (name: string) => string;
  readonly working: (since: string, area: string | null) => string;
  readonly onMeal: (since: string) => string;
  readonly onRest: (since: string) => string;
  readonly notClockedIn: string;
  readonly clockIn: string;
  readonly clockOut: string;
  readonly startMeal: string;
  readonly startRest: string;
  readonly endBreak: string;
  readonly job: string;
  readonly keepJob: string;
  readonly noJob: string;
  readonly switchJob: string;
  readonly switchArea: string;
  readonly pickArea: string;
  readonly areaFromShift: string;
  readonly change: string;
  readonly doneIn: (time: string) => string;
  readonly doneOut: (time: string) => string;
  readonly doneMeal: (time: string) => string;
  readonly doneRest: (time: string) => string;
  readonly doneBreakEnd: (time: string) => string;
  readonly doneSwitch: (time: string, area: string | null) => string;
  readonly nextShifts: string;
  readonly noShifts: string;
  readonly today: string;
  readonly shiftToday: (start: string, end: string) => string;
  readonly range: (start: string, end: string) => string;
  readonly savedOnTablet: string;
  readonly waiting: (count: number) => string;
  readonly online: string;
  readonly offline: string;
  readonly sending: string;
  readonly notFound: string;
  readonly wrongPin: (left: number) => string;
  readonly locked: (time: string) => string;
  readonly noPin: string;
  readonly alreadyDone: string;
  readonly alreadyIn: (since: string | null) => string;
  readonly notIn: string;
  readonly onBreakNow: string;
  readonly notOnBreak: string;
  readonly weekLocked: string;
  readonly smile: string;
  readonly photoIn: (seconds: number) => string;
  readonly noCamera: string;
  readonly language: string;
  readonly tryAgain: string;
  readonly linkInactive: string;
  readonly linkInactiveHelp: string;
  readonly paused: string;
  readonly pausedHelp: string;
  readonly unverified: string;
  readonly tapToStart: string;
  readonly loading: string;
  // Phone clock
  readonly phoneTitle: string;
  readonly noSignal: string;
  readonly phoneOff: string;
  readonly farAway: (distance: string, site: string) => string;
  readonly blocked: (distance: string, site: string) => string;
  readonly locating: string;
  readonly locationNeeded: string;
  readonly locationPrivacy: string;
  readonly yourShiftToday: (start: string, end: string) => string;
  readonly noShiftToday: string;
  readonly saved: string;
}

const EN: Words = {
  scanOrType: 'Scan your badge or type your number',
  typeNumber: 'Type your number',
  scanBadge: 'Scan your badge',
  typeNumberInstead: 'Type my number instead',
  useCamera: 'Use the camera',
  typePin: 'Type your PIN',
  next: 'Next',
  back: 'Back',
  clear: 'Clear',
  cancel: 'Cancel',
  hi: (name) => `Hi ${name}`,
  working: (since, area) => (area ? `Working since ${since} on ${area}` : `Working since ${since}`),
  onMeal: (since) => `On meal break since ${since}`,
  onRest: (since) => `On rest break since ${since}`,
  notClockedIn: 'You are not clocked in.',
  clockIn: 'Clock in',
  clockOut: 'Clock out',
  startMeal: 'Start meal break',
  startRest: 'Start rest break',
  endBreak: 'End break',
  job: 'Job',
  keepJob: 'Keep current job',
  noJob: 'Not on a job',
  switchJob: 'Switch job',
  switchArea: 'Switch area',
  pickArea: 'Where are you working?',
  areaFromShift: 'From your shift today',
  change: 'Change',
  doneIn: (time) => `Clocked in at ${time}`,
  doneOut: (time) => `Clocked out at ${time}`,
  doneMeal: (time) => `Meal break started at ${time}`,
  doneRest: (time) => `Rest break started at ${time}`,
  doneBreakEnd: (time) => `Break ended at ${time}`,
  doneSwitch: (time, area) => (area ? `Switched to ${area} at ${time}` : `Switched at ${time}`),
  nextShifts: 'Your next shifts',
  noShifts: 'No shifts on the schedule yet.',
  today: 'Today',
  shiftToday: (start, end) => `Today ${start} to ${end}`,
  range: (start, end) => `${start} to ${end}`,
  savedOnTablet: 'Saved on this tablet. Will send when online.',
  waiting: (count) => (count === 1 ? '1 punch waiting to send' : `${count} punches waiting to send`),
  online: 'Online',
  offline: 'Offline',
  sending: 'Sending',
  notFound: 'We could not find that number. Check it and try again.',
  wrongPin: (left) =>
    left === 1 ? 'That PIN is not right. 1 try left.' : `That PIN is not right. ${left} tries left.`,
  locked: (time) => `Too many wrong PINs. Try again after ${time}, or ask your supervisor.`,
  noPin: 'You do not have a PIN yet. Ask your supervisor for a PIN slip.',
  alreadyDone: 'Already done. You do not need to tap again.',
  alreadyIn: (since) =>
    since ? `You are already clocked in since ${since}.` : 'You are already clocked in.',
  notIn: 'You are not clocked in. Clock in first.',
  onBreakNow: 'You are on a break. End your break first.',
  notOnBreak: 'You are not on a break.',
  weekLocked: 'That week is already approved for payroll. Ask your supervisor to add this punch.',
  smile: 'Look at the camera',
  photoIn: (seconds) => `Photo in ${seconds}`,
  noCamera: 'The camera did not open. Your punch is saved without a photo.',
  language: 'Español',
  tryAgain: 'Try again',
  linkInactive: 'This link is not active.',
  linkInactiveHelp: 'Ask your manager for a new time clock link.',
  paused: "Punches are paused because this workspace's Crew plan is not active.",
  pausedHelp: 'Punches already saved on this tablet are kept and sent when it is back.',
  unverified: 'Saved. Your supervisor will check the PIN later.',
  tapToStart: 'Tap anywhere to start',
  loading: 'Getting the time clock ready',
  phoneTitle: 'Phone clock',
  noSignal: 'No signal. Use the time clock at the door or try again.',
  phoneOff: 'The phone clock is turned off for your workspace. Use the time clock at the door.',
  farAway: (distance, site) => `You are ${distance} from ${site}. Your supervisor will see this.`,
  blocked: (distance, site) => `You are ${distance} from ${site}. Clock in when you get there.`,
  locating: 'Checking where you are',
  locationNeeded: 'Turn on location for this site, then try again.',
  locationPrivacy: 'Crew keeps only how far you are from the site, never where you are.',
  yourShiftToday: (start, end) => `Your shift today: ${start} to ${end}`,
  noShiftToday: 'No shift on the schedule today.',
  saved: 'Saved',
};

const ES: Words = {
  scanOrType: 'Pase su gafete o escriba su número',
  typeNumber: 'Escriba su número',
  scanBadge: 'Pase su gafete',
  typeNumberInstead: 'Mejor escribo mi número',
  useCamera: 'Usar la cámara',
  typePin: 'Escriba su PIN',
  next: 'Siguiente',
  back: 'Atrás',
  clear: 'Borrar',
  cancel: 'Cancelar',
  hi: (name) => `Hola ${name}`,
  working: (since, area) =>
    area ? `Trabajando desde las ${since} en ${area}` : `Trabajando desde las ${since}`,
  onMeal: (since) => `En comida desde las ${since}`,
  onRest: (since) => `En descanso desde las ${since}`,
  notClockedIn: 'No ha marcado entrada.',
  clockIn: 'Marcar entrada',
  clockOut: 'Marcar salida',
  startMeal: 'Empezar comida',
  startRest: 'Empezar descanso',
  endBreak: 'Terminar descanso',
  job: 'Trabajo',
  keepJob: 'Mantener el trabajo actual',
  noJob: 'Sin trabajo asignado',
  switchJob: 'Cambiar de trabajo',
  switchArea: 'Cambiar de área',
  pickArea: '¿Dónde va a trabajar?',
  areaFromShift: 'De su turno de hoy',
  change: 'Cambiar',
  doneIn: (time) => `Entrada marcada a las ${time}`,
  doneOut: (time) => `Salida marcada a las ${time}`,
  doneMeal: (time) => `Comida empezada a las ${time}`,
  doneRest: (time) => `Descanso empezado a las ${time}`,
  doneBreakEnd: (time) => `Descanso terminado a las ${time}`,
  doneSwitch: (time, area) => (area ? `Cambió a ${area} a las ${time}` : `Cambio marcado a las ${time}`),
  nextShifts: 'Sus próximos turnos',
  noShifts: 'Todavía no hay turnos en el horario.',
  today: 'Hoy',
  shiftToday: (start, end) => `Hoy de ${start} a ${end}`,
  range: (start, end) => `${start} a ${end}`,
  savedOnTablet: 'Guardado en esta tableta. Se enviará cuando haya conexión.',
  waiting: (count) => (count === 1 ? '1 marca por enviar' : `${count} marcas por enviar`),
  online: 'En línea',
  offline: 'Sin conexión',
  sending: 'Enviando',
  notFound: 'No encontramos ese número. Revíselo e intente otra vez.',
  wrongPin: (left) =>
    left === 1
      ? 'Ese PIN no es correcto. Le queda 1 intento.'
      : `Ese PIN no es correcto. Le quedan ${left} intentos.`,
  locked: (time) => `Demasiados PIN incorrectos. Intente después de las ${time} o hable con su supervisor.`,
  noPin: 'Todavía no tiene PIN. Pida a su supervisor una hoja con su PIN.',
  alreadyDone: 'Ya quedó. No necesita marcar otra vez.',
  alreadyIn: (since) => (since ? `Ya marcó entrada a las ${since}.` : 'Ya marcó entrada.'),
  notIn: 'No ha marcado entrada. Marque entrada primero.',
  onBreakNow: 'Está en descanso. Termine su descanso primero.',
  notOnBreak: 'No está en descanso.',
  weekLocked: 'Esa semana ya está aprobada para la nómina. Pida a su supervisor que agregue esta marca.',
  smile: 'Mire a la cámara',
  photoIn: (seconds) => `Foto en ${seconds}`,
  noCamera: 'La cámara no abrió. Su marca se guardó sin foto.',
  language: 'English',
  tryAgain: 'Intentar otra vez',
  linkInactive: 'Este enlace no está activo.',
  linkInactiveHelp: 'Pida a su gerente un enlace nuevo para el reloj.',
  paused: 'Las marcas están en pausa porque el plan de Crew de este espacio de trabajo no está activo.',
  pausedHelp: 'Las marcas ya guardadas en esta tableta se conservan y se envían cuando vuelva.',
  unverified: 'Guardado. Su supervisor revisará el PIN después.',
  tapToStart: 'Toque la pantalla para empezar',
  loading: 'Preparando el reloj',
  phoneTitle: 'Reloj en el teléfono',
  noSignal: 'Sin señal. Use el reloj de la entrada o intente otra vez.',
  phoneOff: 'El reloj en el teléfono está apagado en su empresa. Use el reloj de la entrada.',
  farAway: (distance, site) => `Está a ${distance} de ${site}. Su supervisor lo verá.`,
  blocked: (distance, site) => `Está a ${distance} de ${site}. Marque cuando llegue.`,
  locating: 'Revisando dónde está',
  locationNeeded: 'Active la ubicación para este sitio e intente otra vez.',
  locationPrivacy: 'Crew solo guarda qué tan lejos está del sitio, nunca dónde está.',
  yourShiftToday: (start, end) => `Su turno de hoy: de ${start} a ${end}`,
  noShiftToday: 'No tiene turno hoy.',
  saved: 'Guardado',
};

export const WORDS: Readonly<Record<Lang, Words>> = { en: EN, es: ES };

/** `2300` meters as `2.3 km`, `120` as `120 m`. */
export function distanceText(meters: number | null): string {
  if (meters === null) return '?';
  return meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${meters} m`;
}
