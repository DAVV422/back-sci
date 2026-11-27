import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Catálogo de tipos de emergencia (T1.2).
 *
 * `emergency.type` era texto libre: «Incendio», «incendio» e «Incendio » contaban como tres tipos.
 * Ahora cada emergencia apunta a `emergency_type` (`type_id`) y `type` queda como nombre visible,
 * copiado del catálogo. El catálogo crece solo y un administrador fusiona los duplicados.
 *
 * Relleno:
 * 1. Se siembran la lista que sugería la web y «Sin clasificar».
 * 2. Se agrega cada tipo distinto de `emergency.type` y de `equipment.emergency_types` que no
 *    exista ya normalizado (sin tildes, mayúsculas ni espacios repetidos), con su escritura más usada.
 * 3. Cada emergencia toma su `type_id` y el nombre canónico; los equipos, los nombres canónicos.
 *
 * La normalización es una copia de `normalizeName` (common/utils): una migración no debe cambiar
 * si cambia el código de la aplicación. `down` no recupera la escritura original de los textos.
 */
const SEED_TYPES = [
  'Incendio',
  'Rescate',
  'Accidente Vehicular',
  'Emergencia Médica',
  'Materiales Peligrosos',
  'Inundación',
  'Derrumbe',
  'Sin clasificar',
];
const UNCLASSIFIED = 'Sin clasificar';

const clean = (name: string | null | undefined) => (name ?? '').trim().replace(/\s+/g, ' ');
const normalize = (name: string | null | undefined) =>
  clean(name).normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

export class EmergencyType1794900000000 implements MigrationInterface {
  name = 'EmergencyType1794900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "emergency_type" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "name" character varying(50) NOT NULL,
        "normalized_name" character varying(50) NOT NULL,
        "is_deleted" boolean NOT NULL DEFAULT false,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_emergency_type" PRIMARY KEY ("id")
      )`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_emergency_type_normalized" ON "emergency_type" ("normalized_name") WHERE NOT is_deleted`,
    );
    await queryRunner.query(`ALTER TABLE "emergency" ADD "type_id" uuid`);
    await queryRunner.query(
      `ALTER TABLE "emergency" ADD CONSTRAINT "FK_emergency_type_id" FOREIGN KEY ("type_id") REFERENCES "emergency_type"("id") ON DELETE SET NULL`,
    );
    await queryRunner.query(`CREATE INDEX "idx_emergency_type_id" ON "emergency" ("type_id")`);

    // Nombre canónico por clave normalizada: primero la lista sembrada, después la escritura más usada.
    const canonical = new Map<string, string>();
    for (const name of SEED_TYPES) canonical.set(normalize(name), name);

    const emergencyTypes: { type: string; uses: string }[] = await queryRunner.query(
      `SELECT type, COUNT(*) AS uses FROM emergency GROUP BY type ORDER BY COUNT(*) DESC, type`,
    );
    const equipmentTypes: { type: string; uses: string }[] = await queryRunner.query(
      `SELECT t AS type, COUNT(*) AS uses FROM equipment, unnest(emergency_types) AS t GROUP BY t ORDER BY COUNT(*) DESC, t`,
    );
    for (const { type } of [...emergencyTypes, ...equipmentTypes]) {
      const key = normalize(type);
      if (key && !canonical.has(key)) canonical.set(key, clean(type).slice(0, 50));
    }

    const ids = new Map<string, string>();
    for (const [key, name] of canonical) {
      const [row] = await queryRunner.query(
        `INSERT INTO emergency_type (name, normalized_name) VALUES ($1, $2) RETURNING id`,
        [name, key.slice(0, 50)],
      );
      ids.set(key, row.id);
    }

    // Emergencias: cada escritura distinta a su tipo; vacío → «Sin clasificar».
    for (const { type } of emergencyTypes) {
      const key = normalize(type) || normalize(UNCLASSIFIED);
      await queryRunner.query(`UPDATE emergency SET type_id = $1, type = $2 WHERE type IS NOT DISTINCT FROM $3`, [
        ids.get(key),
        canonical.get(key),
        type,
      ]);
    }

    // Equipos: nombres canónicos y sin repetidos.
    const equipment: { id: string; emergency_types: string[] }[] = await queryRunner.query(
      `SELECT id, emergency_types FROM equipment WHERE cardinality(emergency_types) > 0`,
    );
    for (const item of equipment) {
      const next: string[] = [];
      for (const type of item.emergency_types) {
        const name = canonical.get(normalize(type));
        if (name && !next.includes(name)) next.push(name);
      }
      await queryRunner.query(`UPDATE equipment SET emergency_types = $1 WHERE id = $2`, [next, item.id]);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "idx_emergency_type_id"`);
    await queryRunner.query(`ALTER TABLE "emergency" DROP CONSTRAINT "FK_emergency_type_id"`);
    await queryRunner.query(`ALTER TABLE "emergency" DROP COLUMN "type_id"`);
    await queryRunner.query(`DROP TABLE "emergency_type"`);
  }
}
