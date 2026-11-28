/**
 * Criterio único de «evaluación de triage vigente» (T3.3): la última **por la hora en que se hizo**
 * (`occurred_at`), y a igual hora la última registrada. Lo usan el resumen del 207 del Centro de
 * Mando, los reportes de víctimas y, con la misma regla, la web (`buildVictimStatuses`).
 *
 * Hoy el servidor fija la hora al registrar, así que coincide con el orden de registro. Cuando el
 * móvil sincronice evaluaciones hechas sin conexión (fase 4), una evaluación que llega tarde no debe
 * pisar a otra hecha después. Las expresiones esperan el alias `r` para la tabla `registration`.
 */

/** La evaluación más reciente primero (para `DISTINCT ON` o `ARRAY_AGG(... ORDER BY ...)[1]`). */
export const LATEST_EVALUATION_FIRST = 'COALESCE(r.occurred_at, r.created_at) DESC, r.created_at DESC';

/** La primera evaluación primero (para comparar la primera con la última). */
export const EARLIEST_EVALUATION_FIRST = 'COALESCE(r.occurred_at, r.created_at) ASC, r.created_at ASC';
