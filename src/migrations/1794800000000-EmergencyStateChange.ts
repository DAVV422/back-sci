import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Historial de cambios de estado de la emergencia (T1.1).
 *
 * `emergency.state` guarda solo el estado actual. Sin el historial no se puede medir la duración,
 * el tiempo de activación ni la tasa de cancelación con sus motivos. La tabla la escribe un trigger
 * `AFTER INSERT OR UPDATE OF state` (como `organization_change`), así queda registrado aunque el
 * cambio venga de la web, del lote móvil o de un `UPDATE` hecho a mano.
 *
 * El trigger no conoce al usuario ni el motivo: los lee de variables de la transacción que fija el
 * servicio (`set_config('sci.actor_id' | 'sci.reason', …, true)`, ver `setDbActor`). Si faltan, la
 * fila queda igual, sin usuario. `sci_current_actor()` también la usa el historial de
 * disponibilidad (UserAvailabilityChange).
 *
 * Relleno: el alta de cada emergencia en `created_at` y, si ya no está pendiente, un paso directo al
 * estado actual en `updated_at`; las dos marcadas `is_approximate`. No se inventan los pasos
 * intermedios. El motivo de las canceladas sale de la bitácora («Emergencia cancelada: …»), la
 * única fuente que había.
 */
export class EmergencyStateChange1794800000000 implements MigrationInterface {
  name = 'EmergencyStateChange1794800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "emergency_state_change" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "emergency_id" uuid NOT NULL,
        "from_state" character varying(1),
        "to_state" character varying(1) NOT NULL,
        "user_id" uuid,
        "user_name" character varying(201),
        "reason" character varying(500),
        "is_approximate" boolean NOT NULL DEFAULT false,
        "occurred_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_emergency_state_change" PRIMARY KEY ("id"),
        CONSTRAINT "FK_emergency_state_change_emergency" FOREIGN KEY ("emergency_id")
          REFERENCES "emergency"("id") ON DELETE CASCADE
      )`);
    await queryRunner.query(
      `CREATE INDEX "idx_emergency_state_change_emergency" ON "emergency_state_change" ("emergency_id", "occurred_at")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_emergency_state_change_to" ON "emergency_state_change" ("to_state", "occurred_at")`,
    );

    // Quién hizo el cambio, según la transacción. Un valor que no sea un uuid se ignora.
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION sci_current_actor() RETURNS uuid
      LANGUAGE plpgsql STABLE AS $$
      DECLARE
          raw text := current_setting('sci.actor_id', true);
      BEGIN
          IF raw ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
              RETURN raw::uuid;
          END IF;
          RETURN NULL;
      END $$`);

    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION sci_emergency_state_change() RETURNS trigger
      LANGUAGE plpgsql AS $$
      DECLARE
          actor uuid := sci_current_actor();
          why text := NULLIF(trim(current_setting('sci.reason', true)), '');
          actor_name text;
      BEGIN
          IF TG_OP = 'UPDATE' AND OLD.state IS NOT DISTINCT FROM NEW.state THEN
              RETURN NEW;
          END IF;
          IF actor IS NOT NULL THEN
              SELECT trim(u.name || ' ' || u.last_name) INTO actor_name FROM "user" u WHERE u.id = actor;
          END IF;
          INSERT INTO emergency_state_change (emergency_id, from_state, to_state, user_id, user_name, reason, occurred_at)
          VALUES (
              NEW.id,
              CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD.state END,
              NEW.state,
              actor,
              actor_name,
              CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE left(why, 500) END,
              CASE WHEN TG_OP = 'INSERT' THEN COALESCE(NEW.occurred_at, now()) ELSE now() END
          );
          RETURN NEW;
      END $$`);
    await queryRunner.query(
      `CREATE TRIGGER "trg_emergency_state_change" AFTER INSERT OR UPDATE OF "state" ON "emergency" FOR EACH ROW EXECUTE FUNCTION sci_emergency_state_change()`,
    );

    // Relleno: alta de cada emergencia (todas, también las borradas: el conteo debe coincidir).
    await queryRunner.query(`
      INSERT INTO emergency_state_change (emergency_id, from_state, to_state, is_approximate, occurred_at)
      SELECT e.id, NULL, 'p', true, e.created_at FROM emergency e`);
    // Paso directo al estado actual. En las canceladas, el motivo, la hora y el autor de la bitácora.
    await queryRunner.query(`
      INSERT INTO emergency_state_change (emergency_id, from_state, to_state, user_id, user_name, reason, is_approximate, occurred_at)
      SELECT e.id, 'p', e.state, c.user_id, c.user_name, c.reason, true, GREATEST(COALESCE(c.created_at, e.updated_at), e.created_at)
        FROM emergency e
        LEFT JOIN LATERAL (
            SELECT a.user_id, trim(u.name || ' ' || u.last_name) AS user_name,
                   left(substring(a.description FROM ${'Emergencia cancelada: '.length + 1}), 500) AS reason,
                   a.created_at
              FROM action a
              LEFT JOIN "user" u ON u.id = a.user_id
             WHERE e.state = 'c' AND a.emergency_id = e.id AND a.description LIKE 'Emergencia cancelada: %'
             ORDER BY a.created_at DESC
             LIMIT 1
        ) c ON true
       WHERE e.state <> 'p'`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TRIGGER IF EXISTS "trg_emergency_state_change" ON "emergency"`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS sci_emergency_state_change()`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS sci_current_actor()`);
    await queryRunner.query(`DROP TABLE "emergency_state_change"`);
  }
}
