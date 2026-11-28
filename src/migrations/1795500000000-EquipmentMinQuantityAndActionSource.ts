import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Datos para los reportes de recursos y calidad del proceso (T3.5):
 * 1. `equipment.min_quantity` (`int`, nulable): umbral de stock crítico. Sin mínimo, el equipo no
 *    aparece en el reporte de stock crítico.
 * 2. `action.source` (`manual` | `system` | `voice`): origen de cada entrada de la bitácora, con
 *    relleno heurístico para las filas existentes según `audio_id` y los prefijos de las entradas
 *    automáticas del sistema.
 */
export class EquipmentMinQuantityAndActionSource1795500000000 implements MigrationInterface {
  name = 'EquipmentMinQuantityAndActionSource1795500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "equipment" ADD "min_quantity" integer`);
    await queryRunner.query(
      `ALTER TABLE "equipment" ADD CONSTRAINT "CHK_equipment_min_quantity" CHECK ("min_quantity" IS NULL OR "min_quantity" >= 0)`,
    );

    await queryRunner.query(
      `ALTER TABLE "action" ADD "source" character varying(20) NOT NULL DEFAULT 'manual'`,
    );
    await queryRunner.query(
      `ALTER TABLE "action" ADD CONSTRAINT "CHK_action_source" CHECK ("source" IN ('manual', 'system', 'voice'))`,
    );

    await queryRunner.query(`
      UPDATE "action"
         SET "source" = CASE
           WHEN "audio_id" IS NOT NULL THEN 'voice'
           WHEN "description" LIKE 'Emergencia creada.%'
             OR "description" IN ('Emergencia activada', 'Emergencia reabierta', 'Evaluación Inicial registrada')
             OR "description" LIKE 'Emergencia cancelada:%'
             OR "description" LIKE 'Arribo a la escena:%'
             OR "description" LIKE 'Arribo corregido:%'
             OR "description" LIKE 'Arribo borrado%'
             OR "description" LIKE 'Comandante de Incidente inicial asignado:%'
             OR "description" LIKE 'Traspaso de mando:%'
             OR "description" LIKE 'Formularios finalizados en bloque%'
             OR "description" LIKE 'Formulario 201 finalizado%'
             OR "description" LIKE 'Formulario 207 finalizado%'
             OR "description" LIKE 'Asignación anulada:%'
             OR "description" LIKE 'Liberado:%'
             OR "description" LIKE 'Despacho de recurso:%'
             OR "description" LIKE 'Devolución de recurso:%'
             OR "description" LIKE 'Corrección de despacho:%'
             OR "description" LIKE 'Despacho anulado:%'
             OR "description" LIKE 'Despacho de vehículo %'
             OR "description" LIKE 'Vehículo % devuelto%'
             OR "description" LIKE 'Equipo agregado a %'
           THEN 'system'
           ELSE 'manual'
         END`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "action" DROP CONSTRAINT "CHK_action_source"`);
    await queryRunner.query(`ALTER TABLE "action" DROP COLUMN "source"`);
    await queryRunner.query(`ALTER TABLE "equipment" DROP CONSTRAINT "CHK_equipment_min_quantity"`);
    await queryRunner.query(`ALTER TABLE "equipment" DROP COLUMN "min_quantity"`);
  }
}
