import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as path from 'node:path';
import { buffer } from 'node:stream/consumers';
import { Repository } from 'typeorm';
import { IStorageService } from '../../common/interfaces/storage.interface';
import { audioKeyFromPath } from '../../common/services/storage/storage-keys';
import { AUDIO_TYPES } from '../../common/services/storage/stored-files';
import { AudioEntity } from '../../incident_module/action/entities/audio.entity';
import { AiProviderError } from '../ai-provider.error';
import { AI_CONFIG, AiConfig, AiStageConfig } from '../config/ai-config';
import { SpeechToTextProvider, STT_PROVIDER } from '../interfaces/speech-to-text-provider.interface';
import { StageHandler, StageResult } from './stage-handler.interface';
import { VocabularyService } from './vocabulary.service';

const LANGUAGE = 'es-BO';

/** Un valor fuera de 0 a 1 no entra en la columna, y no vale perder por eso una transcripción ya pagada. */
const toConfidence = (value?: number): number | null =>
  Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;

/**
 * Voz a texto (T5.4). Hay dos motivos para `skipped`, y `transcription` los distingue: vacía si no se
 * reconoció voz; sin valor si la nota pasa de `AI_MAX_AUDIO_SECONDS` y no se envió.
 */
@Injectable()
export class TranscribeStage implements StageHandler {
  readonly stage = 'transcribe';
  readonly provider: string;
  readonly config: AiStageConfig;
  private readonly maxSeconds: number;

  constructor(
    @InjectRepository(AudioEntity) private readonly audios: Repository<AudioEntity>,
    @Inject('STORAGE_SERVICE') private readonly storage: IStorageService,
    @Inject(STT_PROVIDER) private readonly stt: SpeechToTextProvider,
    private readonly vocabulary: VocabularyService,
    @Inject(AI_CONFIG) config: AiConfig,
  ) {
    this.provider = stt.name;
    this.config = config.stt;
    this.maxSeconds = config.maxAudioSeconds;
  }

  async run(audioId: string, signal: AbortSignal): Promise<StageResult> {
    const audio = await this.audios.findOne({ where: { id: audioId }, relations: ['action'] });
    // Una nota que se borró mientras esperaba no debe salir del servidor.
    if (!audio || audio.isDeleted || audio.action?.isDeleted) return { audioStatus: 'skipped' };

    const duration = Number(audio.duration) || undefined;
    if (duration > this.maxSeconds) return { audioStatus: 'skipped' };

    const key = audioKeyFromPath(audio.pathAudio);
    const result = await this.stt.transcribe(
      {
        audio: await this.read(key),
        mimeType: AUDIO_TYPES[path.extname(key).toLowerCase()] ?? 'application/octet-stream',
        fileName: audio.fileName,
        durationSeconds: duration,
        language: LANGUAGE,
        hints: await this.vocabulary.transcriptionHints(),
      },
      signal,
    );
    // PostgreSQL no admite el carácter nulo en un texto.
    const transcription = result.text.replace(/\0/g, '').trim();
    return {
      audioStatus: transcription ? 'extracting' : 'skipped',
      next: transcription ? 'extract' : undefined,
      usage: { billedSeconds: result.billedSeconds },
      save: async (manager) => {
        await manager.update(AudioEntity, audioId, {
          transcription,
          transcriptionConfidence: toConfidence(result.confidence),
          transcribedAt: new Date(),
          transcriptionProvider: this.provider,
        });
      },
    };
  }

  private async read(key: string): Promise<Buffer> {
    try {
      return await buffer((await this.storage.get(key)).stream);
    } catch (error) {
      const missing = error instanceof NotFoundException;
      throw new AiProviderError(missing ? 'El archivo de audio no existe.' : 'No se pudo leer el archivo de audio.', {
        retryable: !missing,
        cause: error,
      });
    }
  }
}
