import { EntityManager } from 'typeorm';

/**
 * Fija quién hace el cambio (y por qué) para los triggers de historial de la base
 * (`emergency_state_change`, `user_availability_change`). Los triggers no conocen al usuario de la
 * API: lo leen con `sci_current_actor()` y `current_setting('sci.reason', true)`.
 *
 * El tercer parámetro `true` de `set_config` limita los valores a la transacción en curso, así que
 * `manager` debe ser el de una transacción (`queryRunner.manager` o el de `transaction(...)`):
 * fuera de una, el valor se perdería antes del `UPDATE`. Sin actor, la fila de historial queda igual,
 * pero sin usuario.
 */
export async function setDbActor(
  manager: EntityManager,
  actorId?: string | null,
  reason?: string | null,
): Promise<void> {
  await manager.query(
    `SELECT set_config('sci.actor_id', $1, true), set_config('sci.reason', $2, true)`,
    [actorId ?? '', reason ?? ''],
  );
}
