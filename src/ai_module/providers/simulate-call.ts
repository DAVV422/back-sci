import { setTimeout as sleep } from 'node:timers/promises';
import { AiMockConfig } from '../config/ai-config';
import { AiProviderError } from '../ai-provider.error';

/** Demora y fallos a pedido de los simulados, para probar la espera y los reintentos de la cola (T5.3). */
export async function simulateCall(config: AiMockConfig, signal?: AbortSignal): Promise<void> {
  if (config.delayMs) await sleep(config.delayMs, undefined, { signal });
  if (Math.random() < config.failRate) {
    throw new AiProviderError('Fallo simulado (AI_MOCK_FAIL_RATE).', { retryable: true });
  }
}
