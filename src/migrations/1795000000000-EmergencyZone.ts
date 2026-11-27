import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Zona administrativa de la emergencia (T1.3): departamento, municipio y distrito, para los reportes
 * territoriales. Ninguno es obligatorio, ni al registrar ni al finalizar (decisión 38).
 *
 * - `department`: uno de los nueve (enum `Department`, validado en el DTO y aquí con un CHECK).
 * - `municipality` y `district`: texto libre con autocompletado a partir de lo ya usado.
 * - `institution.default_department`: precarga el departamento en el formulario.
 *
 * Sin relleno: no hay de dónde sacar el dato. Lo anterior queda «Sin zona» en los reportes.
 */
const DEPARTMENTS = ['BENI', 'CHUQUISACA', 'COCHABAMBA', 'LA_PAZ', 'ORURO', 'PANDO', 'POTOSI', 'SANTA_CRUZ', 'TARIJA'];
const IN_LIST = DEPARTMENTS.map((d) => `'${d}'`).join(', ');

export class EmergencyZone1795000000000 implements MigrationInterface {
  name = 'EmergencyZone1795000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "emergency" ADD "department" character varying(20)`);
    await queryRunner.query(`ALTER TABLE "emergency" ADD "municipality" character varying(100)`);
    await queryRunner.query(`ALTER TABLE "emergency" ADD "district" character varying(100)`);
    await queryRunner.query(
      `ALTER TABLE "emergency" ADD CONSTRAINT "CHK_emergency_department" CHECK ("department" IS NULL OR "department" IN (${IN_LIST}))`,
    );
    await queryRunner.query(`CREATE INDEX "idx_emergency_zone" ON "emergency" ("department", "municipality")`);
    await queryRunner.query(`ALTER TABLE "institution" ADD "default_department" character varying(20)`);
    await queryRunner.query(
      `ALTER TABLE "institution" ADD CONSTRAINT "CHK_institution_default_department" CHECK ("default_department" IS NULL OR "default_department" IN (${IN_LIST}))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "institution" DROP CONSTRAINT "CHK_institution_default_department"`);
    await queryRunner.query(`ALTER TABLE "institution" DROP COLUMN "default_department"`);
    await queryRunner.query(`DROP INDEX "idx_emergency_zone"`);
    await queryRunner.query(`ALTER TABLE "emergency" DROP CONSTRAINT "CHK_emergency_department"`);
    await queryRunner.query(`ALTER TABLE "emergency" DROP COLUMN "district"`);
    await queryRunner.query(`ALTER TABLE "emergency" DROP COLUMN "municipality"`);
    await queryRunner.query(`ALTER TABLE "emergency" DROP COLUMN "department"`);
  }
}
