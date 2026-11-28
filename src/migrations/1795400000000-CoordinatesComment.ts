import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Unifica los comentarios de coordenadas en la base y las entidades (T2.4):
 * - En `emergency` (`coordinates`, `coordinates_pc`, `coordinates_e`): arreglo `[longitud, latitud]`
 *   (orden GeoJSON). El comentario anterior de `coordinates` decía el orden inverso.
 * - En `form201` (`situation_map`, `affected_areas_map`): objetos JSON con `{ lat, lng }`.
 */
export class CoordinatesComment1795400000000 implements MigrationInterface {
  name = 'CoordinatesComment1795400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `COMMENT ON COLUMN "emergency"."coordinates" IS '[longitud, latitud] (orden GeoJSON)'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN "emergency"."coordinates_pc" IS '[longitud, latitud] (orden GeoJSON)'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN "emergency"."coordinates_e" IS '[longitud, latitud] (orden GeoJSON)'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN "form201"."situation_map" IS 'Puntos con objeto { lat, lng } en grados decimales (WGS84)'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN "form201"."affected_areas_map" IS 'Puntos con objeto { lat, lng } y recorte { north, south, east, west } en grados decimales (WGS84)'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `COMMENT ON COLUMN "emergency"."coordinates" IS 'Array with latitude and longitude'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN "emergency"."coordinates_pc" IS 'Array with longitude and latitude'`,
    );
    await queryRunner.query(
      `COMMENT ON COLUMN "emergency"."coordinates_e" IS 'Array with longitude and latitude'`,
    );
    await queryRunner.query(`COMMENT ON COLUMN "form201"."situation_map" IS NULL`);
    await queryRunner.query(`COMMENT ON COLUMN "form201"."affected_areas_map" IS NULL`);
  }
}
