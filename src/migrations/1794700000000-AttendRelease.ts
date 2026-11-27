import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Liberar al personal, distinto de anular una asignación (T1.7).
 *
 * Hasta aquí desmovilizar a alguien era borrar su asignación (`is_deleted`), y el historial de la
 * organización lo registraba como `removed`, igual que una asignación hecha por error. `released`
 * solo aparecía cuando el CI entregaba el mando. Desde ahora:
 *
 * - **liberar** (`PATCH /attend/:id/release`) pone `is_active = false` y `released_at` con la hora
 *   real de la desmovilización → evento `released`;
 * - **anular** (`DELETE /attend/:id`) queda para las asignaciones equivocadas → evento `removed`.
 *
 * El trigger usa `released_at` como momento de la liberación: con el móvil sincronizando tarde, la
 * hora de la sincronización falsearía las horas de participación. Sin `released_at`, sigue `now()`.
 *
 * Sin relleno: lo anterior queda como `removed` porque no se sabe cuál fue cada caso. Los reportes
 * de horas tratan `removed` previo a esta migración como fin de tramo.
 */
export class AttendRelease1794700000000 implements MigrationInterface {
  name = 'AttendRelease1794700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "attend" ADD "released_at" TIMESTAMP WITH TIME ZONE`);
    await queryRunner.query(sciAttendOrganizationChange('COALESCE(NEW.released_at, now())'));
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(sciAttendOrganizationChange('now()'));
    await queryRunner.query(`ALTER TABLE "attend" DROP COLUMN "released_at"`);
  }
}

/** La función de OrganizationHistory1792200000000, con el momento de la liberación como parámetro. */
function sciAttendOrganizationChange(releasedAt: string): string {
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
            PERFORM sci_record_organization_change(NEW, 'released', ${releasedAt}, NULL);
        ELSIF NOT OLD.is_active AND NEW.is_active THEN
            PERFORM sci_record_organization_change(NEW, 'assigned', now(), NULL);
        ELSIF NEW.is_active AND OLD.charge_id IS DISTINCT FROM NEW.charge_id THEN
            PERFORM sci_record_organization_change(NEW, 'charge_changed', now(), OLD.charge_id);
        END IF;
        RETURN NEW;
    END $$`;
}
