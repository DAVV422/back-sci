import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Acota lo ya guardado en `audit_log` a lo que la auditoría registra desde ahora (T6.1).
 *
 * Hasta aquí el subscriber auditaba todas las entidades con su foto completa, así que la tabla
 * contiene datos de salud de víctimas (copiados fuera de las reglas de acceso del 207), `token_hash`
 * de cada inicio de sesión y una fila por cada entrada de bitácora o notificación. Esta migración:
 *
 * 1. borra las filas de entidades que no son administrativas (la misma lista que
 *    `AUDITED_ENTITIES` del subscriber);
 * 2. quita de las que quedan los campos de contraseñas, tokens y secretos.
 *
 * **Borra datos y no se puede deshacer**: lo borrado no tenía por qué estar ahí, pero conviene un
 * respaldo de la base (`scripts/backup.sh`) antes de desplegarla en producción.
 */
const AUDITED_ENTITIES = [
  'UserEntity',
  'InstitutionEntity',
  'ChargeEntity',
  'EquipmentEntity',
  'VehicleEntity',
  'VehicleLoadItemEntity',
  'HealthFacilityEntity',
];

export class AuditLogScope1794600000000 implements MigrationInterface {
  name = 'AuditLogScope1794600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "audit_log" WHERE NOT ("entity_name" = ANY($1))`, [AUDITED_ENTITIES]);

    for (const column of ['old_values', 'new_values']) {
      await queryRunner.query(`
        UPDATE "audit_log"
           SET "${column}" = "${column}" - ARRAY(
                 SELECT key FROM jsonb_object_keys("${column}") AS key
                  WHERE key ~* '(password|token|secret)')
         WHERE jsonb_typeof("${column}") = 'object'
           AND EXISTS (SELECT 1 FROM jsonb_object_keys("${column}") AS key
                        WHERE key ~* '(password|token|secret)')`);
    }
  }

  public async down(): Promise<void> {
    // Irreversible: los datos borrados no se pueden reconstruir. No hay nada que deshacer en el
    // esquema.
  }
}
