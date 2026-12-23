import { MigrationInterface, QueryRunner } from 'typeorm';

/** Por qué una nota de voz no se analizó con IA (T5.4): la bitácora lo explica. */
export class AudioAiSkipReason1796000000000 implements MigrationInterface {
  name = 'AudioAiSkipReason1796000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "audio" ADD "ai_skip_reason" character varying(30)`);
    await queryRunner.query(`
      ALTER TABLE "audio" ADD CONSTRAINT "CHK_audio_ai_skip_reason" CHECK ("ai_skip_reason" IN
        ('too_long', 'unknown_duration', 'no_speech', 'deleted'))`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "audio" DROP CONSTRAINT "CHK_audio_ai_skip_reason"`);
    await queryRunner.query(`ALTER TABLE "audio" DROP COLUMN "ai_skip_reason"`);
  }
}
