import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { setTimeout as sleep } from 'node:timers/promises';
import { NotificationService } from '../../notification/services/notification.service';
import { RealtimeService } from '../../notification/services/realtime.service';
import { AiProviderError } from '../ai-provider.error';
import { AI_CONFIG, AiConfig } from '../config/ai-config';
import { STAGE_HANDLERS, StageHandler, StageResult } from '../stages/stage-handler.interface';
import { AiJobService, ClaimedJob } from './ai-job.service';
import { AiStage } from './ai-status';

export const POLL_INTERVAL_MS = 3000;
/** Docker mata el proceso a los 10 s de pedirle que se detenga: hay que terminar antes. */
const DRAIN_MS = 5000;
const CANCEL_MS = 2000;

const FAILED_MESSAGE: Readonly<Record<AiStage, string>> = {
  transcribe: 'No se pudo transcribir tu nota de voz; el audio está guardado.',
  extract: 'No se pudieron extraer los datos de tu nota de voz; el audio está guardado.',
};

/** Procesa la cola de IA dentro de la API. Cada etapa tiene su límite, para que una lenta no frene a la otra. */
@Injectable()
export class AiWorkerService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(AiWorkerService.name);
  private readonly running = new Map<AiStage, number>();
  private readonly claiming = new Set<AiStage>();
  /** Todo lo que está en curso, para esperarlo al apagar. */
  private readonly inFlight = new Set<Promise<void>>();
  private readonly cancel = new AbortController();
  private timer?: NodeJS.Timeout;
  private stopping = false;
  private queueDown = false;

  constructor(
    @Inject(AI_CONFIG) private readonly config: AiConfig,
    @Inject(STAGE_HANDLERS) private readonly handlers: readonly StageHandler[],
    private readonly jobs: AiJobService,
    private readonly notifications: NotificationService,
    private readonly realtime: RealtimeService,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.enabled) return;
    this.timer = setInterval(() => this.poll(), POLL_INTERVAL_MS);
  }

  /**
   * Aquí y no en `onApplicationShutdown`, donde TypeORM ya cierra la base. Lo que no termina a
   * tiempo se cancela y vuelve a la cola sin gastar un intento.
   */
  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    clearInterval(this.timer);
    if (await this.drained(DRAIN_MS)) return;
    this.cancel.abort();
    await this.drained(CANCEL_MS);
  }

  poll(): void {
    for (const handler of this.handlers) this.track(this.fill(handler));
  }

  /** Toma tantos trabajos como lugares libres tenga la etapa. */
  private async fill(handler: StageHandler): Promise<void> {
    const { stage } = handler;
    if (this.stopping || this.claiming.has(stage)) return;
    this.claiming.add(stage);
    try {
      for (const { audioId, failed } of await this.jobs.recoverStale(stage, handler.config.timeoutMs)) {
        this.logger.warn(`Trabajo interrumpido (${stage}, audio ${audioId}): ${failed ? 'sin más intentos' : 'se retoma'}.`);
        await this.announce(audioId, failed ? stage : undefined);
      }
      const free = handler.config.concurrency - (this.running.get(stage) ?? 0);
      const claimed = free > 0 ? await this.jobs.claim(stage, free, handler.provider) : [];
      for (const job of claimed) this.start(handler, job);
      this.queueDown = false;
    } catch (error) {
      // Con la base caída, un aviso y no uno cada tres segundos.
      if (!this.queueDown) this.logger.error(`No se pudo leer la cola de IA: ${error?.message}`);
      this.queueDown = true;
    } finally {
      this.claiming.delete(stage);
    }
  }

  private start(handler: StageHandler, job: ClaimedJob): void {
    const { stage } = handler;
    this.running.set(stage, (this.running.get(stage) ?? 0) + 1);
    this.track(
      this.process(handler, job)
        // Sin base no se puede cerrar: queda `running` y se retoma como colgado.
        .catch((error) => this.logger.error(`No se pudo cerrar el trabajo ${job.id}: ${error?.message}`))
        .finally(() => {
          this.running.set(stage, this.running.get(stage) - 1);
          this.track(this.fill(handler));
        }),
    );
  }

  private async process(handler: StageHandler, job: ClaimedJob): Promise<void> {
    await this.announce(job.audioId);
    let result: StageResult;
    try {
      result = await handler.run(job.audioId, this.cancel.signal);
    } catch (error) {
      if (this.cancel.signal.aborted) return this.jobs.release(job);
      return this.fail(job, error);
    }
    let saved: boolean;
    try {
      saved = await this.jobs.complete(job, result);
    } catch (error) {
      // Un choque entre transacciones o un corte con la base: vale la pena volver a intentarlo.
      this.logger.error(`No se pudo guardar el resultado del trabajo ${job.id}: ${error?.message}`);
      return this.fail(job, new AiProviderError('No se pudo guardar el resultado.', { retryable: true }));
    }
    if (!saved) return this.discarded(job);
    await this.announce(job.audioId);
  }

  private async fail(job: ClaimedJob, error: unknown): Promise<void> {
    // Solo `AiProviderError` garantiza un mensaje sin claves ni datos: de otro se guarda apenas el tipo.
    const known = error instanceof AiProviderError;
    const message = known ? error.message : `Error interno (${(error as Error)?.name ?? 'desconocido'}).`;
    const outcome = await this.jobs.fail(job, { message, retryable: known && error.retryable });
    if (outcome === 'lost') return this.discarded(job);
    const summary = `${job.stage} del audio ${job.audioId}, intento ${job.attempts}: ${message}`;
    if (outcome === 'retry') this.logger.warn(`Se reintentará ${summary}`);
    else this.logger.error(`Falló ${summary}`, known ? undefined : (error as Error)?.stack);
    await this.announce(job.audioId, outcome === 'failed' ? job.stage : undefined);
  }

  private discarded(job: ClaimedJob): void {
    this.logger.warn(`Resultado tardío descartado (${job.stage}, audio ${job.audioId}): otro retomó el trabajo.`);
  }

  /** Refresca la bitácora y, si una etapa falló del todo, avisa al autor. Nunca frena la cola. */
  private async announce(audioId: string, failedStage?: AiStage): Promise<void> {
    try {
      const target = await this.jobs.findTarget(audioId);
      if (!target) return;
      if (target.actionId) this.realtime.notifyEmergency(target.emergencyId, 'action', 'update', target.actionId);
      if (failedStage) {
        this.notifications.notifyUsers([target.userId], {
          type: 'ai_failed',
          title: 'Nota de voz sin procesar',
          message: FAILED_MESSAGE[failedStage],
          emergencyId: target.emergencyId,
        });
      }
    } catch (error) {
      this.logger.warn(`No se pudo avisar del audio ${audioId}: ${error?.message}`);
    }
  }

  private track(work: Promise<void>): void {
    this.inFlight.add(work);
    void work.finally(() => this.inFlight.delete(work));
  }

  /** Espera a que no quede nada en curso. `false` si se acabó el tiempo. */
  private async drained(limitMs: number): Promise<boolean> {
    const limit = new AbortController();
    const expired = sleep(limitMs, true, { signal: limit.signal }).catch(() => true);
    try {
      // En bucle: un trabajo que termina todavía puede dejar otra tarea en curso.
      while (this.inFlight.size) {
        if (await Promise.race([expired, Promise.all(this.inFlight).then(() => false)])) return false;
      }
      return true;
    } finally {
      limit.abort();
    }
  }
}
