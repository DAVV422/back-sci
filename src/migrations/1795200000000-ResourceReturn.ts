import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Fecha de cada devolución de recursos (T1.5): para el tiempo de uso (despacho → devolución) y para
 * detectar el equipo que no vuelve. `resource.amount_returned` es el acumulado; cada devolución,
 * parcial o total, queda como una fila con su hora y su usuario.
 *
 * No hace falta trigger: toda devolución pasa por `ResourceService.returnWithin`, que inserta la
 * fila en la misma transacción. Queda dicho en el comentario de la columna.
 *
 * Relleno: por cada despacho con `amount_returned > 0`, una fila con ese total en `updated_at`,
 * aproximada. Los vehículos no necesitan nada: `vehicle_dispatch.returned_at` ya existe.
 */
export class ResourceReturn1795200000000 implements MigrationInterface {
  name = 'ResourceReturn1795200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "resource_return" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "resource_id" uuid NOT NULL,
        "amount" integer NOT NULL,
        "user_id" uuid,
        "occurred_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "is_approximate" boolean NOT NULL DEFAULT false,
        CONSTRAINT "PK_resource_return" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_resource_return_amount" CHECK ("amount" > 0),
        CONSTRAINT "FK_resource_return_resource" FOREIGN KEY ("resource_id") REFERENCES "resource"("id") ON DELETE CASCADE
      )`);
    await queryRunner.query(
      `CREATE INDEX "idx_resource_return_resource" ON "resource_return" ("resource_id", "occurred_at")`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN "resource"."amount_returned" IS 'Acumulado de resource_return. Solo lo modifica ResourceService.returnWithin, que inserta la fila de la devolución en la misma transacción.'`,
    );
    await queryRunner.query(`
      INSERT INTO resource_return (resource_id, amount, occurred_at, is_approximate)
      SELECT id, amount_returned, updated_at, true FROM resource WHERE amount_returned > 0`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`COMMENT ON COLUMN "resource"."amount_returned" IS NULL`);
    await queryRunner.query(`DROP TABLE "resource_return"`);
  }
}
