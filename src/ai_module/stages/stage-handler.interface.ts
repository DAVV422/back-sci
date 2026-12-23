import type { EntityManager } from 'typeorm';
import type { AiStageConfig } from '../config/ai-config';
import type { AiSkipReason, AiStage, AudioAiStatus } from '../queue/ai-status';

/** Token de inyección: las etapas que el trabajador atiende. */
export const STAGE_HANDLERS = 'STAGE_HANDLERS';

export interface StageResult {
  /** Estado del audio al terminar esta etapa. */
  readonly audioStatus: AudioAiStatus;
  /** Con `skipped`, por qué. */
  readonly skipReason?: AiSkipReason;
  /** Etapa siguiente, si hay. */
  readonly next?: AiStage;
  /** Guarda lo obtenido, en la transacción que cierra el trabajo. */
  readonly save?: (manager: EntityManager) => Promise<void>;
  readonly usage?: { readonly billedSeconds?: number; readonly inputTokens?: number; readonly outputTokens?: number };
}

/**
 * Lo que hace cada etapa. No escribe en la base por su cuenta: devuelve `save`, para que un
 * resultado tardío se descarte entero. Solo se reintenta un `AiProviderError` con `retryable`.
 */
export interface StageHandler {
  readonly stage: AiStage;
  readonly provider: string;
  readonly config: AiStageConfig;
  run(audioId: string, signal: AbortSignal): Promise<StageResult>;
}
