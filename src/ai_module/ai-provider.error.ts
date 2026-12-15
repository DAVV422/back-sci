/**
 * Fallo de un proveedor de IA. `retryable` le dice a la cola (T5.3) si conviene reintentar:
 * sí ante un corte, una espera agotada, un 429 o un 5xx; no ante una clave inválida o un audio
 * que el proveedor rechaza. El mensaje se guarda: nunca debe llevar la clave ni datos del audio.
 */
export class AiProviderError extends Error {
  readonly retryable: boolean;

  constructor(message: string, options: { retryable: boolean; cause?: unknown }) {
    super(message);
    this.name = 'AiProviderError';
    this.retryable = options.retryable;
    this.cause = options.cause;
  }

  readonly cause?: unknown;
}
