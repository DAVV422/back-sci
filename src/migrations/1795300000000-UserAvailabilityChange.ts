import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Historial de disponibilidad del personal (T1.6): quién estaba en servicio en una fecha dada, para
 * comparar la disponibilidad real con la demanda (reporte «Personal en servicio»).
 *
 * `user.is_operational` guarda solo el valor actual y entra por tres caminos (alta, edición y estado
 * de guardia). Un trigger `AFTER INSERT OR UPDATE OF is_operational` los cubre a todos: inserta una
 * fila en el alta y cada vez que el valor cambia. El autor sale de `sci_current_actor()`
 * (migración EmergencyStateChange), que el servicio de usuarios fija en la transacción.
 *
 * Relleno: una fila por usuario no eliminado con su valor actual, en `updated_at`, aproximada.
 * Estado vigente en la fecha F = la última fila de cada usuario con `occurred_at <= F`.
 */
export class UserAvailabilityChange1795300000000 implements MigrationInterface {
  name = 'UserAvailabilityChange1795300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "user_availability_change" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "user_id" uuid NOT NULL,
        "is_operational" boolean NOT NULL,
        "changed_by" uuid,
        "is_approximate" boolean NOT NULL DEFAULT false,
        "occurred_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_user_availability_change" PRIMARY KEY ("id"),
        CONSTRAINT "FK_user_availability_change_user" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE
      )`);
    await queryRunner.query(
      `CREATE INDEX "idx_user_availability_user" ON "user_availability_change" ("user_id", "occurred_at")`,
    );
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION sci_user_availability_change() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
          IF TG_OP = 'UPDATE' AND OLD.is_operational IS NOT DISTINCT FROM NEW.is_operational THEN
              RETURN NEW;
          END IF;
          INSERT INTO user_availability_change (user_id, is_operational, changed_by)
          VALUES (NEW.id, NEW.is_operational, sci_current_actor());
          RETURN NEW;
      END $$`);
    await queryRunner.query(
      `CREATE TRIGGER "trg_user_availability_change" AFTER INSERT OR UPDATE OF "is_operational" ON "user" FOR EACH ROW EXECUTE FUNCTION sci_user_availability_change()`,
    );
    await queryRunner.query(`
      INSERT INTO user_availability_change (user_id, is_operational, is_approximate, occurred_at)
      SELECT id, is_operational, true, updated_at FROM "user" WHERE NOT is_deleted`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TRIGGER IF EXISTS "trg_user_availability_change" ON "user"`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS sci_user_availability_change()`);
    await queryRunner.query(`DROP TABLE "user_availability_change"`);
  }
}
