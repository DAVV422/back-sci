import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Cola de las notas de voz (fase 5, T5.3):
 * 1. `ai_job`: un trabajo por audio y etapa. `lock_token` identifica a quien lo tiene tomado: solo
 *    él puede cerrarlo.
 * 2. `audio.ai_status`: en qué va cada nota. Null = la IA estaba apagada cuando se guardó.
 */
export class AiJobs1795800000000 implements MigrationInterface {
  name = 'AiJobs1795800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "ai_job" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "audio_id" uuid NOT NULL,
        "stage" character varying(20) NOT NULL,
        "status" character varying(20) NOT NULL DEFAULT 'pending',
        "attempts" integer NOT NULL DEFAULT 0,
        "max_attempts" integer NOT NULL DEFAULT 7,
        "run_after" timestamptz NOT NULL DEFAULT now(),
        "locked_at" timestamptz,
        "lock_token" uuid,
        "last_error" text,
        "provider" character varying(50),
        "billed_seconds" numeric(10,2),
        "input_tokens" integer,
        "output_tokens" integer,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "finished_at" timestamptz,
        CONSTRAINT "PK_ai_job" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_ai_job_stage" CHECK ("stage" IN ('transcribe', 'extract')),
        CONSTRAINT "CHK_ai_job_status" CHECK ("status" IN ('pending', 'running', 'done', 'failed')),
        CONSTRAINT "FK_ai_job_audio" FOREIGN KEY ("audio_id") REFERENCES "audio"("id") ON DELETE CASCADE
      )`);
    await queryRunner.query(
      `CREATE INDEX "idx_ai_job_pick" ON "ai_job" ("status", "run_after") WHERE "status" IN ('pending', 'running')`,
    );
    await queryRunner.query(`CREATE UNIQUE INDEX "uq_ai_job_audio_stage" ON "ai_job" ("audio_id", "stage")`);

    await queryRunner.query(`ALTER TABLE "audio" ADD "ai_status" character varying(30)`);
    await queryRunner.query(`
      ALTER TABLE "audio" ADD CONSTRAINT "CHK_audio_ai_status" CHECK ("ai_status" IN
        ('queued', 'transcribing', 'extracting', 'awaiting_confirmation', 'done', 'failed', 'skipped'))`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "audio" DROP CONSTRAINT "CHK_audio_ai_status"`);
    await queryRunner.query(`ALTER TABLE "audio" DROP COLUMN "ai_status"`);
    await queryRunner.query(`DROP TABLE "ai_job"`);
  }
}
