/**
 * Periodo de mando al que pertenece un Formulario 201 (T8.7): hay un 201 por mando, y la hoja
 * impresa de cada uno lleva las imágenes oficiales subidas durante ese periodo.
 *
 * - Los periodos salen de las asignaciones de Comandante del Incidente, ordenadas por inicio.
 * - El primero empieza con la emergencia (las fotos de antes de asignar CI son de su mando).
 * - Cada uno termina en la liberación por traspaso (`releasedAt`); el siguiente empieza ahí, así
 *   no hay huecos ni solapes aunque la hora de asignación esté redondeada al minuto.
 * - El último queda abierto: tras el cierre de la emergencia no se pueden subir fotos.
 */
export interface CommanderAssignment {
  readonly userId: string;
  /** Inicio declarado de la asignación (`occurred_at`), o su alta si no hay. */
  readonly start: Date;
  readonly releasedAt: Date | null;
}

export interface CommandPeriod {
  readonly userId: string | null;
  readonly from: Date;
  /** `null`: sin fin (mando vigente o hasta el cierre). */
  readonly to: Date | null;
}

export function commandPeriods(assignments: readonly CommanderAssignment[], emergencyCreatedAt: Date): CommandPeriod[] {
  const sorted = [...assignments].sort((a, b) => a.start.getTime() - b.start.getTime());
  return sorted.map((assignment, index) => {
    const previous = sorted[index - 1];
    const from =
      index === 0
        ? new Date(Math.min(emergencyCreatedAt.getTime(), assignment.start.getTime()))
        : (previous.releasedAt ?? assignment.start);
    return { userId: assignment.userId, from, to: assignment.releasedAt ?? null };
  });
}

/**
 * El periodo del 201: el del CI que lo redactó (su asignación más reciente que empezó antes de
 * crear el formulario); si lo redactó otro (p. ej. un manager), el periodo en curso al crearlo.
 * Sin ninguna asignación de CI, toda la emergencia.
 */
export function commandPeriodFor(
  form: { readonly authorId: string | null; readonly createdAt: Date },
  assignments: readonly CommanderAssignment[],
  emergencyCreatedAt: Date,
): CommandPeriod {
  const periods = commandPeriods(assignments, emergencyCreatedAt);
  if (!periods.length) return { userId: null, from: emergencyCreatedAt, to: null };
  const created = form.createdAt.getTime();
  const contains = (p: CommandPeriod) => p.from.getTime() <= created && (p.to === null || created < p.to.getTime());
  const byAuthor = periods.filter((p) => p.userId === form.authorId && p.from.getTime() <= created);
  return byAuthor[byAuthor.length - 1] ?? periods.find(contains) ?? periods[periods.length - 1];
}
