import { NotFoundException } from '@nestjs/common';
import { Readable } from 'node:stream';
import { readAiConfig } from '../config/ai-config';
import { TranscribeStage } from './transcribe.stage';

describe('TranscribeStage', () => {
  const audio = { id: 'a1', pathAudio: 'data/audios/u1/e1/audio_1.m4a', fileName: 'nota.m4a', duration: '12.50' };
  const signal = new AbortController().signal;
  let stored: any;
  let storage: { get: jest.Mock };
  let stt: { name: string; transcribe: jest.Mock };
  let stage: TranscribeStage;

  beforeEach(() => {
    stored = { ...audio };
    storage = { get: jest.fn(async () => ({ stream: Readable.from([Buffer.from('so'), Buffer.from('nido')]), size: 6 })) };
    stt = { name: 'p', transcribe: jest.fn().mockResolvedValue({ text: ' Dos heridos\0. ', billedSeconds: 13 }) };
    stage = new TranscribeStage({ findOne: async () => stored } as any, storage as any, stt, readAiConfig({}));
  });

  it('envía el archivo guardado y devuelve el texto para guardar, con la extracción a continuación', async () => {
    const result = await stage.run('a1', signal);
    expect(storage.get).toHaveBeenCalledWith('audios/u1/e1/audio_1.m4a');
    expect(stt.transcribe).toHaveBeenCalledWith(
      { audio: Buffer.from('sonido'), mimeType: 'audio/mp4', fileName: 'nota.m4a', durationSeconds: 12.5, language: 'es-BO' },
      signal,
    );
    expect(result).toMatchObject({ audioStatus: 'extracting', next: 'extract', usage: { billedSeconds: 13 } });
    const update = jest.fn();
    await result.save({ update } as any);
    expect(update).toHaveBeenCalledWith(expect.anything(), 'a1', { transcription: 'Dos heridos.' });
  });

  it('sin voz reconocida no sigue a la extracción', async () => {
    stt.transcribe.mockResolvedValue({ text: '  ' });
    const result = await stage.run('a1', signal);
    expect(result.audioStatus).toBe('skipped');
    expect(result.next).toBeUndefined();
  });

  it.each([
    ['el audio borrado', { ...audio, isDeleted: true }],
    ['la acción borrada', { ...audio, action: { isDeleted: true } }],
    ['el audio inexistente', null],
  ])('con %s no envía nada al proveedor', async (_case, value) => {
    stored = value;
    expect(await stage.run('a1', signal)).toEqual({ audioStatus: 'skipped' });
    expect(stt.transcribe).not.toHaveBeenCalled();
  });

  it('un archivo que no existe no se reintenta; un fallo de lectura sí', async () => {
    storage.get.mockRejectedValue(new NotFoundException());
    await expect(stage.run('a1', signal)).rejects.toMatchObject({ retryable: false });
    storage.get.mockRejectedValue(new Error('EIO /data/audios'));
    await expect(stage.run('a1', signal)).rejects.toMatchObject({
      retryable: true,
      message: 'No se pudo leer el archivo de audio.',
    });
  });
});
