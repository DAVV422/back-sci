import { Logger } from '@nestjs/common';

type MusicMetadata = typeof import('music-metadata');

const logger = new Logger('AudioDuration');
let library: Promise<MusicMetadata> | undefined;

/**
 * Duración real de un audio, en segundos, leída de su cabecera (o recorriéndolo, si el formato no
 * la trae). `null` si no se puede medir: archivo dañado o formato que la librería no entiende.
 * La que declara el cliente no basta: decide si la nota se analiza con IA (T5.4).
 */
export async function measureAudioSeconds(data: Buffer, mimeType: string): Promise<number | null> {
  try {
    // `music-metadata` es un módulo ES: se carga recién al usarlo, una sola vez.
    library ??= import('music-metadata');
    const { format } = await (await library).parseBuffer(
      data,
      { mimeType, size: data.length },
      { duration: true, skipCovers: true },
    );
    const seconds = format.duration;
    return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 100) / 100 : null;
  } catch (error) {
    logger.warn(`No se pudo medir la duración del audio (${mimeType}): ${error?.message}`);
    return null;
  }
}
