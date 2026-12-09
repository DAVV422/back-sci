import { Response } from 'express';
import * as path from 'path';
import { StoredObject } from '../../interfaces/storage.interface';

/**
 * Tipos de las imágenes **ya guardadas**, para servirlas. Las subidas nuevas pasan por
 * `ImageProcessingService` (T8.2), que verifica la firma real y guarda WebP o PNG.
 */
export const IMAGE_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

/** Tipo de contenido por extensión del archivo guardado (nunca el que mandó el cliente). */
export function contentTypeFor(fileName: string, fallback = 'application/octet-stream'): string {
  const ext = path.extname(fileName).toLowerCase();
  return IMAGE_TYPES[ext] ?? AUDIO_TYPES[ext] ?? fallback;
}

export const AUDIO_TYPES: Record<string, string> = {
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.webm': 'audio/webm',
  '.3gp': 'audio/3gpp',
  '.amr': 'audio/amr',
};

/** Envía un archivo del almacenamiento con cabeceras seguras. */
export function sendStoredObject(
  res: Response,
  object: StoredObject,
  options: { contentType: string; fileName?: string; cache?: string },
): void {
  res.setHeader('Content-Type', options.contentType);
  res.setHeader('Content-Length', String(object.size));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', options.cache ?? 'private, max-age=300');
  if (options.fileName) {
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(options.fileName)}"`);
  }
  object.stream.on('error', () => res.destroy());
  object.stream.pipe(res);
}
