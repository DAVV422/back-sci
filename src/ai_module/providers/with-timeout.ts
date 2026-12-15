import { AiProviderError } from '../ai-provider.error';

/**
 * Corta la llamada a un proveedor cuando pasa su tiempo de espera o quien llama la cancela. Además de
 * avisar por `signal`, rechaza por su cuenta: un adaptador que ignore la señal no puede dejar colgado
 * al trabajador de la cola.
 */
export async function withTimeout<T>(
  name: string,
  timeoutMs: number,
  call: (signal: AbortSignal) => Promise<T>,
  outer?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  let stop: (message: string) => void;
  const stopped = new Promise<never>((_, reject) => {
    stop = (message) => {
      reject(new AiProviderError(`${name}: ${message}`, { retryable: true }));
      controller.abort();
    };
  });
  const cancel = () => stop('llamada cancelada.');
  const timer = setTimeout(() => stop(`sin respuesta en ${timeoutMs / 1000} s.`), timeoutMs);
  outer?.addEventListener('abort', cancel, { once: true });
  if (outer?.aborted) cancel();
  try {
    return await Promise.race([stopped, call(controller.signal)]);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', cancel);
  }
}
