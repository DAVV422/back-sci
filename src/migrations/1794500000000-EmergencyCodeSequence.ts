import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Secuencia para el código `EMG-xxx` de las emergencias (T4.2).
 *
 * Antes el código salía de `MAX(código) + 1` dentro de la transacción del alta, sin bloqueo: dos
 * altas simultáneas leían el mismo máximo y la segunda fallaba contra el índice único de `code`. Con
 * el móvil sincronizando emergencias creadas sin conexión, varios teléfonos que recuperan señal a la
 * vez lo vuelven probable. Una secuencia no se bloquea ni se repite; puede dejar huecos si un alta
 * se revierte, y es aceptable: el código identifica, no cuenta emergencias.
 *
 * Arranca en el siguiente al máximo existente. Solo cuenta los códigos con el formato `EMG-<dígitos>`,
 * para que un código fuera de formato no rompa el cálculo (el `CAST` anterior fallaba con él).
 */
export class EmergencyCodeSequence1794500000000 implements MigrationInterface {
  name = 'EmergencyCodeSequence1794500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE SEQUENCE "emergency_code_seq" START WITH 1 MINVALUE 1`);
    await queryRunner.query(`
      SELECT setval('emergency_code_seq',
        COALESCE((SELECT MAX(CAST(SUBSTRING(code FROM 5) AS INTEGER)) FROM emergency WHERE code ~ '^EMG-[0-9]+$'), 0) + 1,
        false)`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP SEQUENCE IF EXISTS "emergency_code_seq"`);
  }
}
