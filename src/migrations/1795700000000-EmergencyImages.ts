import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Imágenes de la emergencia (fase 8, T8.3):
 * 1. `emergency_image`: cada foto subida, ya procesada (WebP + miniatura), cuáles son oficiales
 *    y cuándo se borró (por quien la subió o por el plazo).
 * 2. `emergency`: límites propios (los fija el suadmin para una emergencia puntual; null = los
 *    del sistema) y `images_purge_at`, cuándo se borran las no oficiales (T8.4).
 * 3. `system_setting`: parámetros que solo edita el suadmin (clave → valor JSON).
 * Los archivos no se tocan: `down` borra solo la estructura.
 */
export class EmergencyImages1795700000000 implements MigrationInterface {
  name = 'EmergencyImages1795700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "emergency_image" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "is_deleted" boolean NOT NULL DEFAULT false,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        "emergency_id" uuid NOT NULL,
        "file_name" character varying(255) NOT NULL,
        "thumb_file_name" character varying(255) NOT NULL,
        "width" integer NOT NULL,
        "height" integer NOT NULL,
        "size_bytes" integer NOT NULL,
        "original_size_bytes" integer NOT NULL,
        "original_format" character varying(10) NOT NULL,
        "caption" character varying(300),
        "taken_at" timestamptz,
        "latitude" double precision,
        "longitude" double precision,
        "uploaded_by_id" uuid NOT NULL,
        "uploaded_at" timestamptz NOT NULL DEFAULT now(),
        "is_official" boolean NOT NULL DEFAULT false,
        "official_marked_by_id" uuid,
        "official_marked_at" timestamptz,
        "deleted_at" timestamptz,
        "deleted_reason" character varying(20),
        "client_generated_id" uuid,
        CONSTRAINT "PK_emergency_image" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_emergency_image_client_generated_id" UNIQUE ("client_generated_id"),
        CONSTRAINT "CHK_emergency_image_deleted_reason" CHECK ("deleted_reason" IS NULL OR "deleted_reason" IN ('user', 'expired')),
        CONSTRAINT "FK_emergency_image_emergency" FOREIGN KEY ("emergency_id") REFERENCES "emergency"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_emergency_image_uploaded_by" FOREIGN KEY ("uploaded_by_id") REFERENCES "user"("id"),
        CONSTRAINT "FK_emergency_image_official_marked_by" FOREIGN KEY ("official_marked_by_id") REFERENCES "user"("id") ON DELETE SET NULL
      )`);
    await queryRunner.query(
      `CREATE INDEX "idx_emergency_image_emergency" ON "emergency_image" ("emergency_id") WHERE "deleted_at" IS NULL`,
    );

    await queryRunner.query(`ALTER TABLE "emergency" ADD "image_upload_limit" integer`);
    await queryRunner.query(`ALTER TABLE "emergency" ADD "image_official_limit" integer`);
    await queryRunner.query(`ALTER TABLE "emergency" ADD "images_purge_at" timestamptz`);
    await queryRunner.query(
      `CREATE INDEX "idx_emergency_images_purge_at" ON "emergency" ("images_purge_at") WHERE "images_purge_at" IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE "system_setting" (
        "key" character varying(100) NOT NULL,
        "value" jsonb NOT NULL,
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        "updated_by_id" uuid,
        CONSTRAINT "PK_system_setting" PRIMARY KEY ("key"),
        CONSTRAINT "FK_system_setting_updated_by" FOREIGN KEY ("updated_by_id") REFERENCES "user"("id") ON DELETE SET NULL
      )`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "system_setting"`);
    await queryRunner.query(`DROP INDEX "idx_emergency_images_purge_at"`);
    await queryRunner.query(`ALTER TABLE "emergency" DROP COLUMN "images_purge_at"`);
    await queryRunner.query(`ALTER TABLE "emergency" DROP COLUMN "image_official_limit"`);
    await queryRunner.query(`ALTER TABLE "emergency" DROP COLUMN "image_upload_limit"`);
    await queryRunner.query(`DROP INDEX "idx_emergency_image_emergency"`);
    await queryRunner.query(`DROP TABLE "emergency_image"`);
  }
}
