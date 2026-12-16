import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { AiProviderError } from '../ai-provider.error';
import { AiMockConfig, MOCK_PROVIDER } from '../config/ai-config';
import {
  SpeechToTextProvider,
  TranscriptionInput,
  TranscriptionResult,
} from '../interfaces/speech-to-text-provider.interface';
import { simulateCall } from './simulate-call';

/** Un guion que empieza así falla de forma definitiva, para probar ese caso en las pantallas. */
const FAILURE_MARK = '[error]';

export const MOCK_TRANSCRIPT = 'Transcripción simulada: equipo en el lugar, sin novedades.';

/** No escucha el audio: devuelve el guion `<nombre del audio>.txt` si existe, o un texto fijo. */
export class MockSpeechToTextProvider implements SpeechToTextProvider {
  readonly name = MOCK_PROVIDER;

  constructor(private readonly config: AiMockConfig) {}

  async transcribe(input: TranscriptionInput, signal?: AbortSignal): Promise<TranscriptionResult> {
    await simulateCall(this.config, signal);
    const text = (await this.script(input.fileName)) ?? MOCK_TRANSCRIPT;
    if (text.startsWith(FAILURE_MARK)) throw new AiProviderError('Fallo simulado por el guion.', { retryable: false });
    return { text, confidence: text ? 1 : undefined, billedSeconds: input.durationSeconds };
  }

  /** El nombre lo mandó el cliente: solo se aceptan caracteres que no pueden salir de la carpeta. */
  private async script(fileName?: string): Promise<string | null> {
    const base = (fileName ?? '').replace(/\.[^.]*$/, '');
    if (!/^[\w-]+$/.test(base)) return null;
    try {
      return (await readFile(path.join(this.config.scriptsDir, `${base}.txt`), 'utf8')).trim();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }
}
