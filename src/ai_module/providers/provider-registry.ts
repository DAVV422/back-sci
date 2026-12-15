import { AiConfig, AiMockConfig, AiStageConfig, MOCK_PROVIDER } from '../config/ai-config';
import { ExtractionProvider } from '../interfaces/extraction-provider.interface';
import { SpeechToTextProvider } from '../interfaces/speech-to-text-provider.interface';
import { MockExtractionProvider } from './mock-extraction.provider';
import { MockSpeechToTextProvider } from './mock-speech-to-text.provider';
import { withTimeout } from './with-timeout';

type Registry<T> = Readonly<Record<string, (stage: AiStageConfig, mock: AiMockConfig) => T>>;

/** Proveedores por el nombre que va en `AI_STT_PROVIDER`. Para sumar uno, se agrega aquí (T5.8). */
export const STT_PROVIDERS: Registry<SpeechToTextProvider> = {
  [MOCK_PROVIDER]: (_stage, mock) => new MockSpeechToTextProvider(mock),
};

/** Lo mismo para `AI_EXTRACTION_PROVIDER`. */
export const EXTRACTION_PROVIDERS: Registry<ExtractionProvider> = {
  [MOCK_PROVIDER]: (_stage, mock) => new MockExtractionProvider(mock),
};

function build<T>(variable: string, registry: Registry<T>, stage: AiStageConfig, mock: AiMockConfig): T {
  if (!Object.keys(registry).includes(stage.provider)) {
    throw new Error(`${variable}: proveedor desconocido "${stage.provider}". Disponibles: ${Object.keys(registry).join(', ')}.`);
  }
  return registry[stage.provider](stage, mock);
}

/** El tiempo de espera se aplica aquí, a cualquier adaptador: quien llama no puede olvidarlo. */
export function createSttProvider({ stt, mock }: AiConfig, registry = STT_PROVIDERS): SpeechToTextProvider {
  const provider = build('AI_STT_PROVIDER', registry, stt, mock);
  return {
    name: provider.name,
    transcribe: (input, outer) =>
      withTimeout(provider.name, stt.timeoutMs, (signal) => provider.transcribe(input, signal), outer),
  };
}

export function createExtractionProvider({ extraction, mock }: AiConfig, registry = EXTRACTION_PROVIDERS): ExtractionProvider {
  const provider = build('AI_EXTRACTION_PROVIDER', registry, extraction, mock);
  return {
    name: provider.name,
    extract: (input, outer) =>
      withTimeout(provider.name, extraction.timeoutMs, (signal) => provider.extract(input, signal), outer),
  };
}
