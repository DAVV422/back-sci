/** Token de inyección del proveedor de voz a texto. Nadie fuera de `ai_module` conoce el adaptador. */
export const STT_PROVIDER = 'STT_PROVIDER';

export interface TranscriptionInput {
  readonly audio: Buffer;
  /** Uno de los formatos de la lista blanca de subida (`AUDIO_TYPES`). */
  readonly mimeType: string;
  /** Nombre original. Lo usa el simulado para buscar su guion; un adaptador real no debe enviarlo. */
  readonly fileName?: string;
  readonly durationSeconds?: number;
  /** `es-BO`. Si el proveedor no distingue el país, el adaptador usa solo `es`. */
  readonly language: string;
  /** Vocabulario: siglas SCI, cargos, centros de salud. */
  readonly hints?: readonly string[];
}

export interface TranscriptionSegment {
  /** Segundos desde el inicio del audio. */
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface TranscriptionResult {
  /** Vacío si no se reconoció voz: no es un error. */
  readonly text: string;
  readonly segments?: readonly TranscriptionSegment[];
  /** 0 a 1, si el proveedor lo da. */
  readonly confidence?: number;
  /** Para controlar el costo. Un modelo local no factura: lo deja vacío. */
  readonly billedSeconds?: number;
}

/**
 * Voz a texto, en la nube (con clave) o en un servidor propio (decisión 8). Un adaptador:
 * - lanza `AiProviderError` e indica si vale la pena reintentar;
 * - pasa `signal` a su cliente HTTP, para que el tiempo de espera corte de verdad la petición.
 */
export interface SpeechToTextProvider {
  /** Nombre con el que se elige en `AI_STT_PROVIDER`; queda guardado junto a cada resultado. */
  readonly name: string;
  transcribe(input: TranscriptionInput, signal?: AbortSignal): Promise<TranscriptionResult>;
}
