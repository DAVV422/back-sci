import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { SystemSettingsService } from '../../common/system-settings/system-settings.service';
import { AI_CONFIG, AiConfig } from '../config/ai-config';
import { StageResult } from '../stages/stage-handler.interface';
import { AiSkipReason, AiStage, AudioAiStatus, RUNNING_STATUS } from './ai-status';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * Espera después de cada intento fallido: unas 7 horas en total, para que una caída larga del
 * proveedor se resuelva sola. `max_attempts` (7) es uno más que las esperas.
 */
export const RETRY_DELAYS_MS: readonly number[] = [MINUTE, 5 * MINUTE, 15 * MINUTE, HOUR, 2 * HOUR, 4 * HOUR];

/** Margen sobre el tiempo de espera de la etapa antes de dar un trabajo por colgado. */
export const STALE_MARGIN_MS = 5 * MINUTE;

/** Un trabajo tomado. `lockToken` prueba que sigue siendo de quien lo tomó. */
export interface ClaimedJob {
  readonly id: string;
  readonly audioId: string;
  readonly stage: AiStage;
  readonly attempts: number;
  readonly lockToken: string;
}

/** `lost`: otro lo retomó, así que no se guardó nada. */
export type FailureOutcome = 'retry' | 'failed' | 'lost';

export interface RecoveredJob {
  readonly audioId: string;
  readonly failed: boolean;
}

/** A quién y sobre qué avisar de un audio. */
export interface AudioTarget {
  readonly userId: string;
  readonly emergencyId: string;
  readonly actionId: string | null;
}

/** Cola de IA sobre PostgreSQL: cada cambio de `ai_job` va junto con el de `audio.ai_status`. */
@Injectable()
export class AiJobService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(AI_CONFIG) private readonly config: AiConfig,
    private readonly settings: SystemSettingsService,
  ) {}

  /**
   * Encola la transcripción de un audio nuevo, en la transacción que lo guarda: no quedan audios sin
   * trabajo ni trabajos sin audio. Con la IA apagada no hace nada. Una nota más larga que el límite
   * de los parámetros del sistema, o de duración desconocida, se guarda igual pero no se analiza.
   */
  async enqueueAudio(manager: EntityManager, audioId: string, durationSeconds: number | null): Promise<void> {
    if (!this.config.enabled) return;
    const limit = await this.settings.getAudioLimitSeconds();
    if (limit !== null && !durationSeconds) return this.setAudioStatus(manager, audioId, 'skipped', 'unknown_duration');
    if (limit !== null && durationSeconds > limit) return this.setAudioStatus(manager, audioId, 'skipped', 'too_long');
    await this.insert(manager, audioId, 'transcribe');
    await this.setAudioStatus(manager, audioId, 'queued');
  }

  /** Toma hasta `limit` trabajos. `SKIP LOCKED`: dos copias de la API nunca toman el mismo. */
  async claim(stage: AiStage, limit: number, provider: string): Promise<ClaimedJob[]> {
    return this.dataSource.query(
      // El `SELECT` va en un CTE: como subconsulta de `IN`, el planificador puede repetirlo y pasarse del límite.
      `WITH picked AS (
         SELECT id FROM ai_job
          WHERE status = 'pending' AND stage = $1 AND run_after <= now()
          ORDER BY created_at LIMIT $2 FOR UPDATE SKIP LOCKED
       ), claimed AS (
         UPDATE ai_job j
            SET status = 'running', locked_at = now(), lock_token = uuid_generate_v4(),
                attempts = attempts + 1, provider = $3
           FROM picked WHERE j.id = picked.id
         RETURNING j.id, j.audio_id, j.stage, j.attempts, j.lock_token
       ), marked AS (
         UPDATE audio SET ai_status = $4 FROM claimed WHERE audio.id = claimed.audio_id
       )
       SELECT id, audio_id AS "audioId", stage, attempts, lock_token AS "lockToken" FROM claimed`,
      [stage, limit, provider, RUNNING_STATUS[stage]],
    );
  }

  /** Guarda el resultado y encola la etapa siguiente, todo o nada. `false` si otro retomó el trabajo. */
  async complete(job: ClaimedJob, result: StageResult): Promise<boolean> {
    return this.dataSource.transaction(async (manager) => {
      const [, affected] = await manager.query(
        `UPDATE ai_job
            SET status = 'done', finished_at = now(), locked_at = NULL, lock_token = NULL, last_error = NULL,
                billed_seconds = $3, input_tokens = $4, output_tokens = $5
          WHERE id = $1 AND status = 'running' AND lock_token = $2`,
        [
          job.id,
          job.lockToken,
          result.usage?.billedSeconds ?? null,
          result.usage?.inputTokens ?? null,
          result.usage?.outputTokens ?? null,
        ],
      );
      if (!affected) return false;
      await result.save?.(manager);
      await this.setAudioStatus(manager, job.audioId, result.audioStatus, result.skipReason);
      if (result.next) await this.insert(manager, job.audioId, result.next);
      return true;
    });
  }

  async fail(job: ClaimedJob, error: { message: string; retryable: boolean }): Promise<FailureOutcome> {
    const delay = RETRY_DELAYS_MS[Math.min(job.attempts, RETRY_DELAYS_MS.length) - 1];
    return this.dataSource.transaction(async (manager) => {
      const [rows] = await manager.query(
        `UPDATE ai_job
            SET status = CASE WHEN $3::boolean AND attempts < max_attempts THEN 'pending' ELSE 'failed' END,
                finished_at = CASE WHEN $3::boolean AND attempts < max_attempts THEN NULL ELSE now() END,
                run_after = now() + $4 * interval '1 millisecond',
                locked_at = NULL, lock_token = NULL, last_error = $5
          WHERE id = $1 AND status = 'running' AND lock_token = $2
         RETURNING status`,
        [job.id, job.lockToken, error.retryable, delay, error.message.slice(0, 500)],
      );
      if (!rows.length) return 'lost';
      const failed = rows[0].status === 'failed';
      await this.setAudioStatus(manager, job.audioId, failed ? 'failed' : 'queued');
      return failed ? 'failed' : 'retry';
    });
  }

  /** Devuelve un trabajo que la API no alcanzó a terminar al apagarse. No cuenta como intento. */
  async release(job: ClaimedJob): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const [, affected] = await manager.query(
        `UPDATE ai_job
            SET status = 'pending', attempts = attempts - 1, run_after = now(), locked_at = NULL, lock_token = NULL
          WHERE id = $1 AND status = 'running' AND lock_token = $2`,
        [job.id, job.lockToken],
      );
      if (affected) await this.setAudioStatus(manager, job.audioId, 'queued');
    });
  }

  /**
   * Retoma los trabajos que quedaron a medias porque la API se cayó. El que ya gastó sus intentos
   * pasa a `failed`: si no, un audio que tumba la API se repetiría sin fin.
   */
  async recoverStale(stage: AiStage, timeoutMs: number): Promise<RecoveredJob[]> {
    return this.dataSource.query(
      `WITH recovered AS (
         UPDATE ai_job
            SET status = CASE WHEN attempts < max_attempts THEN 'pending' ELSE 'failed' END,
                finished_at = CASE WHEN attempts < max_attempts THEN NULL ELSE now() END,
                run_after = now(), locked_at = NULL, lock_token = NULL,
                last_error = 'El proceso se interrumpió sin terminar.'
          WHERE stage = $1 AND status = 'running' AND locked_at < now() - $2 * interval '1 millisecond'
         RETURNING audio_id, status
       ), marked AS (
         UPDATE audio SET ai_status = CASE WHEN recovered.status = 'failed' THEN 'failed' ELSE 'queued' END
           FROM recovered WHERE audio.id = recovered.audio_id
       )
       SELECT audio_id AS "audioId", status = 'failed' AS failed FROM recovered`,
      [stage, timeoutMs + STALE_MARGIN_MS],
    );
  }

  /** Reproceso manual: los trabajos fallidos del audio empiezan de nuevo, con todos sus intentos. */
  async retry(audioId: string): Promise<void> {
    if (!this.config.enabled) {
      throw new ConflictException('El procesamiento de notas de voz está desactivado.');
    }
    await this.dataSource.transaction(async (manager) => {
      const [, affected] = await manager.query(
        `UPDATE ai_job SET status = 'pending', attempts = 0, run_after = now(), finished_at = NULL
          WHERE audio_id = $1 AND status = 'failed'`,
        [audioId],
      );
      if (affected) return this.setAudioStatus(manager, audioId, 'queued');
      const [audio] = await manager.query(`SELECT 1 FROM audio WHERE id = $1 AND NOT is_deleted`, [audioId]);
      if (!audio) throw new NotFoundException('Audio no encontrado.');
      throw new ConflictException('Esta nota de voz no tiene un procesamiento fallido que reintentar.');
    });
  }

  async findTarget(audioId: string): Promise<AudioTarget | null> {
    const [target] = await this.dataSource.query(
      `SELECT a.user_id AS "userId", a.emergency_id AS "emergencyId", act.id AS "actionId"
         FROM audio a LEFT JOIN action act ON act.audio_id = a.id WHERE a.id = $1`,
      [audioId],
    );
    return target ?? null;
  }

  private async insert(manager: EntityManager, audioId: string, stage: AiStage): Promise<void> {
    await manager.query(
      `INSERT INTO ai_job (audio_id, stage) VALUES ($1, $2) ON CONFLICT (audio_id, stage) DO NOTHING`,
      [audioId, stage],
    );
  }

  private async setAudioStatus(
    manager: EntityManager,
    audioId: string,
    status: AudioAiStatus,
    skipReason: AiSkipReason | null = null,
  ): Promise<void> {
    await manager.query(`UPDATE audio SET ai_status = $2, ai_skip_reason = $3 WHERE id = $1`, [audioId, status, skipReason]);
  }
}
