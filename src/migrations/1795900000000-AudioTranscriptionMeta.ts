import { MigrationInterface, QueryRunner } from 'typeorm';

/** De dónde salió cada transcripción y qué tan segura es (fase 5, T5.4). */
export class AudioTranscriptionMeta1795900000000 implements MigrationInterface {
  name = 'AudioTranscriptionMeta1795900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "audio"
        ADD "transcription_confidence" numeric(4,3),
        ADD "transcribed_at" timestamptz,
        ADD "transcription_provider" character varying(50)`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "audio"
        DROP COLUMN "transcription_provider",
        DROP COLUMN "transcribed_at",
        DROP COLUMN "transcription_confidence"`);
  }
}
