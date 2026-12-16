import * as Joi from 'joi';
import { resolve } from 'node:path';

type EnvLike = Record<string, string | undefined>;

export const AI_CONFIG = 'AI_CONFIG';
export const MOCK_PROVIDER = 'mock';

/** Configuración de una etapa. Cada una elige su proveedor: puede ser una local y la otra en la nube. */
export interface AiStageConfig {
  readonly provider: string;
  /** Dirección del servicio. En un servidor propio es la suya; sin valor, la oficial del proveedor. */
  readonly baseUrl?: string;
  /** Opcional: un servidor propio puede no pedirla. */
  readonly apiKey?: string;
  readonly model?: string;
  readonly timeoutMs: number;
  /** Trabajos a la vez en esta etapa (T5.3). Un modelo local suele aguantar uno solo. */
  readonly concurrency: number;
}

export interface AiMockConfig {
  readonly delayMs: number;
  /** Proporción de llamadas que fallan, de 0 a 1. */
  readonly failRate: number;
  /** Carpeta de los guiones `<nombre del audio>.txt`. */
  readonly scriptsDir: string;
}

export interface AiConfig {
  readonly enabled: boolean;
  /** Una nota más larga no se transcribe: en terreno duran segundos, y los proveedores cobran por tiempo. */
  readonly maxAudioSeconds: number;
  readonly stt: AiStageConfig;
  readonly extraction: AiStageConfig;
  readonly mock: AiMockConfig;
}

const stage = (prefix: string) => ({
  [`${prefix}_PROVIDER`]: Joi.string().default(MOCK_PROVIDER),
  [`${prefix}_BASE_URL`]: Joi.string().uri({ scheme: ['http', 'https'] }),
  [`${prefix}_API_KEY`]: Joi.string(),
  [`${prefix}_MODEL`]: Joi.string(),
  [`${prefix}_TIMEOUT_SECONDS`]: Joi.number().integer().min(1).max(3600).default(120),
  [`${prefix}_CONCURRENCY`]: Joi.number().integer().min(1).max(20).default(2),
});

const schema = Joi.object({
  AI_ENABLED: Joi.boolean().default(false),
  AI_MAX_AUDIO_SECONDS: Joi.number().integer().min(1).max(7200).default(300),
  ...stage('AI_STT'),
  ...stage('AI_EXTRACTION'),
  AI_MOCK_DELAY_MS: Joi.number().integer().min(0).max(600_000).default(0),
  AI_MOCK_FAIL_RATE: Joi.number().min(0).max(1).default(0),
  AI_MOCK_SCRIPTS_DIR: Joi.string().default('test/fixtures/ai'),
});

/**
 * Lee las variables `AI_*`. Un valor inválido lanza: la API no arranca con una configuración a
 * medias. Una variable vacía (`AI_STT_API_KEY=`) cuenta como no definida.
 */
export function readAiConfig(env: EnvLike = process.env): AiConfig {
  const raw = Object.fromEntries(Object.entries(env).filter(([key, value]) => key.startsWith('AI_') && value?.trim()));
  const { value, error } = schema.validate(raw, { abortEarly: false, stripUnknown: true });
  if (error) {
    // Solo la variable y el motivo: el error de Joi lleva dentro los valores, y con ellos las claves.
    const problems = error.details.map((detail) => `${detail.path.join('.')}: valor no válido (${detail.type})`);
    throw new Error(`Configuración de IA inválida:\n- ${problems.join('\n- ')}`);
  }

  const readStage = (prefix: string): AiStageConfig => ({
    provider: value[`${prefix}_PROVIDER`],
    baseUrl: value[`${prefix}_BASE_URL`],
    apiKey: value[`${prefix}_API_KEY`],
    model: value[`${prefix}_MODEL`],
    timeoutMs: value[`${prefix}_TIMEOUT_SECONDS`] * 1000,
    concurrency: value[`${prefix}_CONCURRENCY`],
  });
  return {
    enabled: value.AI_ENABLED,
    maxAudioSeconds: value.AI_MAX_AUDIO_SECONDS,
    stt: readStage('AI_STT'),
    extraction: readStage('AI_EXTRACTION'),
    mock: {
      delayMs: value.AI_MOCK_DELAY_MS,
      failRate: value.AI_MOCK_FAIL_RATE,
      scriptsDir: resolve(value.AI_MOCK_SCRIPTS_DIR),
    },
  };
}

/** En producción un proveedor simulado llenaría los formularios de propuestas falsas. */
export function aiProductionProblems(env: EnvLike = process.env): string[] {
  const { enabled, stt, extraction } = readAiConfig(env);
  if (!enabled) return [];
  return [
    { variable: 'AI_STT_PROVIDER', provider: stt.provider },
    { variable: 'AI_EXTRACTION_PROVIDER', provider: extraction.provider },
  ]
    .filter(({ provider }) => provider === MOCK_PROVIDER)
    .map(({ variable }) => `${variable} no puede ser "${MOCK_PROVIDER}" con AI_ENABLED=true.`);
}
