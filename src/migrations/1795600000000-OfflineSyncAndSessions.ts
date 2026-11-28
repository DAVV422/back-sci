import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Migración para sincronización offline y sesiones móviles (Fase 4 - T4.1, T4.3, T4.5, T4.7):
 * 1. Ids de cliente para emergencia, asignación de personal (attend) y evaluación inicial.
 * 2. Marca de tiempo `synced_at` en emergencia para auditoría de registros offline tardíos.
 * 3. `charge_changed_at` en attend: la hora real de un cambio de cargo hecho sin conexión. El trigger
 *    de `organization_change` la usa (sin valor, `now()`), igual que `released_at` desde T1.7.
 * 4. `updated_by_id` en la evaluación inicial: a quién avisar si una edición sin conexión pisa la suya.
 * 5. Campos en `refresh_token` para identificar sesiones móviles (90 días) y dispositivos (`device_id`).
 */
export class OfflineSyncAndSessions1795600000000 implements MigrationInterface {
  name = 'OfflineSyncAndSessions1795600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Emergency: client_generated_id y synced_at
    await queryRunner.query(`ALTER TABLE "emergency" ADD "client_generated_id" uuid`);
    await queryRunner.query(
      `ALTER TABLE "emergency" ADD CONSTRAINT "UQ_emergency_client_generated_id" UNIQUE ("client_generated_id")`,
    );
    await queryRunner.query(`ALTER TABLE "emergency" ADD "synced_at" timestamptz`);

    // 2. Attend: client_generated_id y charge_changed_at
    await queryRunner.query(`ALTER TABLE "attend" ADD "client_generated_id" uuid`);
    await queryRunner.query(
      `ALTER TABLE "attend" ADD CONSTRAINT "UQ_attend_client_generated_id" UNIQUE ("client_generated_id")`,
    );
    await queryRunner.query(`ALTER TABLE "attend" ADD "charge_changed_at" timestamptz`);
    await queryRunner.query(sciAttendOrganizationChange('COALESCE(NEW.charge_changed_at, now())'));

    // 3. Initial assessment: client_generated_id y quién la editó por última vez
    await queryRunner.query(`ALTER TABLE "initial_assessment" ADD "client_generated_id" uuid`);
    await queryRunner.query(
      `ALTER TABLE "initial_assessment" ADD CONSTRAINT "UQ_initial_assessment_client_generated_id" UNIQUE ("client_generated_id")`,
    );
    await queryRunner.query(`ALTER TABLE "initial_assessment" ADD "updated_by_id" uuid`);
    await queryRunner.query(
      `ALTER TABLE "initial_assessment" ADD CONSTRAINT "FK_initial_assessment_updated_by" FOREIGN KEY ("updated_by_id") REFERENCES "user"("id") ON DELETE SET NULL`,
    );

    // 4. Refresh token: client, device_id, device_name, last_used_at
    await queryRunner.query(
      `ALTER TABLE "refresh_token" ADD "client" character varying(10) NOT NULL DEFAULT 'web'`,
    );
    await queryRunner.query(`ALTER TABLE "refresh_token" ADD "device_id" uuid`);
    await queryRunner.query(`ALTER TABLE "refresh_token" ADD "device_name" character varying(100)`);
    await queryRunner.query(`ALTER TABLE "refresh_token" ADD "last_used_at" timestamptz`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "refresh_token" DROP COLUMN "last_used_at"`);
    await queryRunner.query(`ALTER TABLE "refresh_token" DROP COLUMN "device_name"`);
    await queryRunner.query(`ALTER TABLE "refresh_token" DROP COLUMN "device_id"`);
    await queryRunner.query(`ALTER TABLE "refresh_token" DROP COLUMN "client"`);

    await queryRunner.query(`ALTER TABLE "initial_assessment" DROP CONSTRAINT "FK_initial_assessment_updated_by"`);
    await queryRunner.query(`ALTER TABLE "initial_assessment" DROP COLUMN "updated_by_id"`);
    await queryRunner.query(
      `ALTER TABLE "initial_assessment" DROP CONSTRAINT "UQ_initial_assessment_client_generated_id"`,
    );
    await queryRunner.query(`ALTER TABLE "initial_assessment" DROP COLUMN "client_generated_id"`);

    await queryRunner.query(sciAttendOrganizationChange('now()'));
    await queryRunner.query(`ALTER TABLE "attend" DROP COLUMN "charge_changed_at"`);
    await queryRunner.query(`ALTER TABLE "attend" DROP CONSTRAINT "UQ_attend_client_generated_id"`);
    await queryRunner.query(`ALTER TABLE "attend" DROP COLUMN "client_generated_id"`);

    await queryRunner.query(`ALTER TABLE "emergency" DROP COLUMN "synced_at"`);
    await queryRunner.query(`ALTER TABLE "emergency" DROP CONSTRAINT "UQ_emergency_client_generated_id"`);
    await queryRunner.query(`ALTER TABLE "emergency" DROP COLUMN "client_generated_id"`);
  }
}

/** La función de AttendRelease1794700000000, con el momento del cambio de cargo como parámetro. */
function sciAttendOrganizationChange(chargeChangedAt: string): string {
  return `
    CREATE OR REPLACE FUNCTION sci_attend_organization_change() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
        IF TG_OP = 'INSERT' THEN
            IF NEW.is_active AND NOT NEW.is_deleted THEN
                PERFORM sci_record_organization_change(NEW, 'assigned', COALESCE(NEW.occurred_at, now()), NULL);
            END IF;
            RETURN NEW;
        END IF;
        IF NOT OLD.is_deleted AND NEW.is_deleted THEN
            PERFORM sci_record_organization_change(NEW, 'removed', now(), NULL);
        ELSIF OLD.is_active AND NOT NEW.is_active THEN
            PERFORM sci_record_organization_change(NEW, 'released', COALESCE(NEW.released_at, now()), NULL);
        ELSIF NOT OLD.is_active AND NEW.is_active THEN
            PERFORM sci_record_organization_change(NEW, 'assigned', now(), NULL);
        ELSIF NEW.is_active AND OLD.charge_id IS DISTINCT FROM NEW.charge_id THEN
            PERFORM sci_record_organization_change(NEW, 'charge_changed', ${chargeChangedAt}, OLD.charge_id);
        END IF;
        RETURN NEW;
    END $$`;
}
