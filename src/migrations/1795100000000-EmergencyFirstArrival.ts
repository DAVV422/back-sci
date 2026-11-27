import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Hora de primer arribo a la escena (T1.4). Es el dato del tiempo de respuesta (reporte →
 * activación → arribo). Explícito y no derivado: la asignación la hace la central, que no sabe
 * cuándo llegó la unidad. Lo marcan el CI activo y manager+ (`PATCH /emergency/:id/arrival`).
 *
 * Sin relleno.
 */
export class EmergencyFirstArrival1795100000000 implements MigrationInterface {
  name = 'EmergencyFirstArrival1795100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "emergency" ADD "first_arrival_at" TIMESTAMP WITH TIME ZONE`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "emergency" DROP COLUMN "first_arrival_at"`);
  }
}
