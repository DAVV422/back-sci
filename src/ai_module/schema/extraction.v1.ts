import { TRANSPORT_MEANS, TransportMeans } from '../../victim_registry_module/registration/entities/registration.entity';

export const TRIAGE_COLORS = ['rojo', 'amarillo', 'verde', 'negro'] as const;
export type TriageColor = (typeof TRIAGE_COLORS)[number];

export const EXTRACTION_SEXES = ['M', 'F', 'ND'] as const;
export type ExtractionSex = (typeof EXTRACTION_SEXES)[number];

export interface ExtractedPatient {
  /** Víctima ya registrada a la que se refiere, o `null` si es nueva. */
  matchVictimId: string | null;
  sex: ExtractionSex | null;
  ageEstimated: number | null;
  classification: TriageColor | null;
  transferDestination: string | null;
  transportMeans: TransportMeans | null;
  notes: string | null;
}

export interface ExtractedForm201 {
  situation: string | null;
  objectives: string[] | null;
  safetyMessage: string | null;
  actions: string[] | null;
}

export interface ExtractionOutput {
  actionSummary: string;
  form201: ExtractedForm201 | null;
  form207: { patients: ExtractedPatient[] } | null;
  /** La frase que respalda cada dato. `field` es su ruta: `form207.patients[0].classification`. */
  evidence: { field: string; quote: string }[];
}

export interface ExtractionSchema {
  readonly version: string;
  readonly jsonSchema: Readonly<Record<string, unknown>>;
}

const nullable = (type: string) => ({ type: [type, 'null'] });
const nullableEnum = (values: readonly string[]) => ({ type: ['string', 'null'], enum: [...values, null] });
const nullableTexts = { type: ['array', 'null'], items: { type: 'string' } };
const orNull = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: 'null' }] });
const strictObject = (properties: Record<string, unknown>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

/**
 * Salida pedida al proveedor de extracción. Todos los campos son obligatorios y lo que no se
 * mencionó va en `null`: así lo pueden exigir los modos de «salida estructurada», tanto de las API
 * como de los servidores de modelos locales. Los rangos y largos los validan los DTO (T5.5).
 *
 * Si cambia la forma, se crea `extraction.v2`: cada propuesta guarda la versión con la que nació.
 */
export const EXTRACTION_V1: ExtractionSchema = {
  version: 'extraction.v1',
  jsonSchema: strictObject({
    actionSummary: { type: 'string', description: 'Resumen de la nota en una o dos frases.' },
    form201: orNull(
      strictObject({
        situation: nullable('string'),
        objectives: nullableTexts,
        safetyMessage: nullable('string'),
        actions: { ...nullableTexts, description: 'Estrategias o tácticas mencionadas.' },
      }),
    ),
    form207: orNull(
      strictObject({
        patients: {
          type: 'array',
          items: strictObject({
            matchVictimId: { ...nullable('string'), description: 'id de una víctima del contexto; null si es nueva.' },
            sex: nullableEnum(EXTRACTION_SEXES),
            ageEstimated: nullable('integer'),
            classification: nullableEnum(TRIAGE_COLORS),
            transferDestination: nullable('string'),
            transportMeans: nullableEnum(TRANSPORT_MEANS),
            notes: nullable('string'),
          }),
        },
      }),
    ),
    evidence: {
      type: 'array',
      description: 'Para cada dato de formulario, la frase literal de la transcripción que lo respalda.',
      items: strictObject({ field: { type: 'string' }, quote: { type: 'string' } }),
    },
  }),
};
