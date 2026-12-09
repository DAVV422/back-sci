import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
  UseInterceptors,
  applyDecorators,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';
import { randomUUID } from 'crypto';
import { mkdirSync, promises as fs } from 'fs';
import { diskStorage } from 'multer';
import * as os from 'os';
import * as path from 'path';
import { Observable, finalize } from 'rxjs';

/**
 * Tope de seguridad por archivo. No es un límite práctico (una foto real nunca llega): existe
 * para que nadie tumbe el servidor. El peso real lo resuelve el procesador al recomprimir.
 */
export const IMAGE_UPLOAD_MAX_BYTES = 60 * 1024 * 1024;

/** Carpeta temporal de las subidas: fuera de `data/`, se vacía sola. */
export const IMAGE_UPLOAD_TMP_DIR = path.join(os.tmpdir(), 'sci-image-uploads');

/** Temporales de más de una hora: quedaron de un proceso que se cortó a la mitad. */
const STALE_TMP_MS = 60 * 60 * 1000;

/**
 * multer a **disco temporal**, no a memoria: una foto de cámara de 30 MB × varios usuarios no
 * debe vivir en RAM. Sin filtro por extensión ni MIME: el procesador mira la firma real.
 */
export const imageUploadOptions: MulterOptions = {
  limits: { fileSize: IMAGE_UPLOAD_MAX_BYTES, files: 1 },
  storage: diskStorage({
    destination: (_req, _file, cb) => {
      try {
        mkdirSync(IMAGE_UPLOAD_TMP_DIR, { recursive: true });
        cb(null, IMAGE_UPLOAD_TMP_DIR);
      } catch (error) {
        cb(error as Error, IMAGE_UPLOAD_TMP_DIR);
      }
    },
    // Nombre propio: el del cliente nunca toca el disco.
    filename: (_req, _file, cb) => cb(null, `upload_${randomUUID()}.tmp`),
  }),
};

/** Borra el temporal de la subida al terminar la petición, salga bien o mal. */
@Injectable()
export class DeleteUploadedFileInterceptor implements NestInterceptor {
  private readonly logger = new Logger('DeleteUploadedFileInterceptor');

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<{ file?: Express.Multer.File }>();
    return next.handle().pipe(
      finalize(() => {
        const file = request.file;
        if (file?.path) {
          fs.unlink(file.path).catch(error => {
            if (error?.code !== 'ENOENT') this.logger.warn(`No se pudo borrar el temporal ${file.path}: ${error?.message}`);
          });
        }
      }),
    );
  }
}

/**
 * Recibe **una** imagen en el campo `file`, a disco temporal, y la borra al terminar.
 * Úsalo con `@UploadedFile() file` y pasa `{ path: file.path, originalName: file.originalname }`
 * a `ImageProcessingService.process`.
 */
export function ImageUpload(field = 'file'): MethodDecorator & ClassDecorator {
  return applyDecorators(
    UseInterceptors(FileInterceptor(field, imageUploadOptions), DeleteUploadedFileInterceptor),
  );
}

/** Al iniciar: borra temporales viejos que quedaron de un proceso que se cortó. */
export async function sweepStaleUploads(now = Date.now()): Promise<number> {
  let removed = 0;
  const entries = await fs.readdir(IMAGE_UPLOAD_TMP_DIR).catch(() => [] as string[]);
  for (const name of entries) {
    const file = path.join(IMAGE_UPLOAD_TMP_DIR, name);
    const stat = await fs.stat(file).catch(() => null);
    if (stat?.isFile() && now - stat.mtimeMs > STALE_TMP_MS) {
      await fs.unlink(file).catch(() => undefined);
      removed++;
    }
  }
  return removed;
}
