import type { EmergencyStatus } from '../../organization_module/emergency/enums/emergency-status.enum';
import type { ExtractionSchema, TriageColor } from '../schema/extraction.v1';

/** Token de inyección del proveedor de extracción (LLM). */
export const EXTRACTION_PROVIDER = 'EXTRACTION_PROVIDER';

/** Víctima ya registrada. **Sin identificador ni teléfonos**: no salen del servidor. */
export interface ExtractionVictim {
  readonly id: string;
  /** Orden en la emergencia, desde 1: permite entender «la víctima dos pasó a rojo». */
  readonly number: number;
  readonly sex?: string | null;
  readonly ageEstimated?: number | null;
  /** Triage vigente. */
  readonly classification?: TriageColor | null;
}

/** Lo que la IA necesita para no inventar. Lo arma el servidor (T5.5). */
export interface ExtractionContext {
  readonly emergency: { readonly code: string; readonly type: string; readonly state: EmergencyStatus };
  /** Hora de la nota de voz, ISO 8601 en UTC. */
  readonly recordedAt: string;
  /** Cargo del autor en la emergencia. */
  readonly authorCharge?: string | null;
  /** El 201 abierto, para proponer cambios y no un formulario nuevo. */
  readonly openForm201?: Readonly<Record<string, unknown>> | null;
  readonly victims: readonly ExtractionVictim[];
  /** Nombres conocidos, para normalizar el destino del traslado. */
  readonly healthFacilities: readonly string[];
}

export interface ExtractionInput {
  readonly transcript: string;
  readonly context: ExtractionContext;
  readonly schema: ExtractionSchema;
}

export interface ExtractionResult {
  /** Sin tipo a propósito: se valida siempre contra el esquema en el servidor (T5.5). */
  readonly output: unknown;
  readonly usage?: { readonly inputTokens?: number; readonly outputTokens?: number };
}

/** Datos de una transcripción, en la nube o en un servidor propio. Mismas reglas que `SpeechToTextProvider`. */
export interface ExtractionProvider {
  /** Nombre con el que se elige en `AI_EXTRACTION_PROVIDER`. */
  readonly name: string;
  extract(input: ExtractionInput, signal?: AbortSignal): Promise<ExtractionResult>;
}
