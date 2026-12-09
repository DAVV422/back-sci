import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import type { Sharp } from 'sharp';
import * as exifr from 'exifr';
import { AcceptedImageFormat, SIGNATURE_BYTES, detectImageSignature } from './image-signature';
import { WeightedSemaphore } from './weighted-semaphore';
import { getAppTimezone, isValidTimezone, utcOffsetOf } from '../../../config/timezone';

// Los tipos de sharp 0.35 son ESM (`export default`) y el proyecto compila a CommonJS sin
// `esModuleInterop`: se carga con `require`, que devuelve la función.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const sharp: typeof import('sharp').default = require('sharp');

/**
 * Para qué se guarda la imagen. Define tamaño y formato de salida:
 * - `photo`: fotos de la emergencia (WebP + miniatura).
 * - `croquis`: croquis del 201 (WebP, sin miniatura).
 * - `avatar`: foto de perfil (WebP, 512 px).
 * - `logo`: logo de la institución (PNG, conserva la transparencia, 1024 px).
 */
export type ImageProfile = 'photo' | 'croquis' | 'avatar' | 'logo';

export interface ProcessedImageFile {
  readonly buffer: Buffer;
  readonly width: number;
  readonly height: number;
  readonly sizeBytes: number;
  /** Con punto: `.webp` o `.png`. */
  readonly extension: '.webp' | '.png';
  readonly contentType: 'image/webp' | 'image/png';
}

export interface ProcessedImage {
  readonly image: ProcessedImageFile;
  /** Solo en el perfil `photo`. */
  readonly thumbnail?: ProcessedImageFile;
  readonly originalFormat: AcceptedImageFormat;
  readonly originalSizeBytes: number;
  /** Del EXIF, si venía. Se devuelven para guardarlos en la base: el archivo ya no los lleva. */
  readonly takenAt?: Date;
  readonly latitude?: number;
  readonly longitude?: number;
}

export interface ImageInput {
  /** Archivo en disco (subida con `imageUploadOptions`). */
  readonly path?: string;
  /** Contenido en memoria (pruebas, o copiar una imagen ya guardada). */
  readonly buffer?: Buffer;
  readonly originalName?: string;
}

export interface ProcessOptions {
  /** Lado mayor de las fotos y croquis (parámetro `images.maxLongSidePx`, T8.3). */
  readonly maxLongSidePx?: number;
  /**
   * Zona horaria con que se lee la fecha EXIF cuando la foto no trae su desfase (`OffsetTimeOriginal`):
   * la de la emergencia. Por defecto, la de la institución.
   */
  readonly timezone?: string;
}

/** Una cámara de 100 MP pasa; una «bomba de descompresión» de 20 000 × 20 000 px no. */
export const MAX_INPUT_PIXELS = 120_000_000;
export const DEFAULT_MAX_LONG_SIDE_PX = 2560;
export const THUMBNAIL_LONG_SIDE_PX = 480;
export const PHOTO_WEBP_QUALITY = 82;
const PROCESS_TIMEOUT_SECONDS = 30;

const MIN_SIDE_PX: Record<ImageProfile, number> = { photo: 64, croquis: 64, avatar: 32, logo: 32 };

export const IMAGE_ERRORS = {
  notImage: 'El archivo no es una imagen válida. Se aceptan fotos JPG, PNG, WebP, HEIC, AVIF, TIFF y GIF.',
  raw: 'Las fotos RAW no se admiten: expórtala a JPEG desde la cámara o el computador.',
  svg: 'Las imágenes SVG no se admiten: guárdala como PNG o JPG.',
  damaged: 'La imagen está dañada o incompleta.',
  tooLarge: `La imagen es demasiado grande (más de ${MAX_INPUT_PIXELS / 1_000_000} megapíxeles).`,
  tooSmall: (min: number) => `La imagen es demasiado chica (mínimo ${min} × ${min} píxeles).`,
  timeout: 'La imagen tardó demasiado en procesarse. Intenta con una foto más liviana.',
  missing: 'Adjunta la imagen en el campo "file".',
} as const;

/**
 * Recibe cualquier foto de celular o cámara y guarda una versión **verificada, limpia y liviana**.
 *
 * 1. Reconoce el formato por la firma (nunca por la extensión ni el MIME del cliente).
 * 2. Decodifica con sharp (libvips), rechazando imágenes truncadas y las de más de 120 MP. HEIC se
 *    decodifica aparte con libheif (WebAssembly): sharp precompilado no trae HEVC por patentes.
 * 3. Codifica de nuevo **desde los píxeles**: no sobrevive nada del archivo original (contenido
 *    incrustado, archivos «políglotas», metadatos). La orientación EXIF se aplica antes de descartar.
 * 4. Comprime según el perfil, sin agrandar nunca.
 *
 * Como máximo 2 imágenes a la vez (HEIC, más pesado, de a una) para no saturar el VPS.
 */
@Injectable()
export class ImageProcessingService {
  private readonly logger = new Logger('ImageProcessingService');
  private readonly semaphore = new WeightedSemaphore(2);

  async process(input: ImageInput, profile: ImageProfile, options: ProcessOptions = {}): Promise<ProcessedImage> {
    if (!input || (!input.path && !input.buffer)) throw new BadRequestException(IMAGE_ERRORS.missing);

    const header = await readHeader(input);
    const signature = detectImageSignature(header, input.originalName);
    if (!signature.accepted) {
      throw new BadRequestException(
        signature.reason === 'raw' ? IMAGE_ERRORS.raw : signature.reason === 'svg' ? IMAGE_ERRORS.svg : IMAGE_ERRORS.notImage,
      );
    }
    const format = signature.format;
    const originalSizeBytes = input.buffer ? input.buffer.length : (await fs.stat(input.path!)).size;

    return this.semaphore.run(format === 'heic' ? 2 : 1, async () => {
      const started = Date.now();
      const [source, exif] = await Promise.all([this.openSource(input, format), readExif(input, options.timezone ?? getAppTimezone())]);
      const minSide = MIN_SIDE_PX[profile];
      if (Math.min(source.width, source.height) < minSide) throw new BadRequestException(IMAGE_ERRORS.tooSmall(minSide));
      const result = await this.encode(source.image, profile, options).catch(error => {
        throw toBadRequest(error);
      });
      this.logger.log(
        `[process] ${profile} ${format} ${originalSizeBytes} B → ${result.image.sizeBytes} B ` +
        `${result.image.width}x${result.image.height} en ${Date.now() - started} ms`,
      );
      return { ...result, originalFormat: format, originalSizeBytes, ...exif };
    });
  }

  /** Abre la imagen con sharp, verificando dimensiones; HEIC pasa antes por libheif. */
  private async openSource(input: ImageInput, format: AcceptedImageFormat): Promise<OpenedImage> {
    if (format === 'heic') return this.openHeic(input);

    const image = sharp(input.buffer ?? input.path!, {
      failOn: 'truncated',
      limitInputPixels: MAX_INPUT_PIXELS,
      animated: false, // GIF/WebP animado: solo el primer cuadro
      sequentialRead: true,
    });
    const metadata = await image.metadata().catch(error => {
      throw toBadRequest(error);
    });
    if (!metadata.width || !metadata.height) throw new BadRequestException(IMAGE_ERRORS.damaged);
    if (metadata.width * metadata.height > MAX_INPUT_PIXELS) throw new BadRequestException(IMAGE_ERRORS.tooLarge);
    // En un GIF animado `height` suma todos los cuadros: se toma el del primero.
    return { image, width: metadata.width, height: metadata.pageHeight ?? metadata.height };
  }

  private async openHeic(input: ImageInput): Promise<OpenedImage> {
    const buffer = input.buffer ?? (await fs.readFile(input.path!));
    // `heic-decode` no trae tipos. Se carga solo al llegar un HEIC (el WebAssembly pesa).
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const decode = require('heic-decode') as HeicDecode;
    let images: Awaited<ReturnType<HeicDecode['all']>>;
    try {
      images = await withTimeout(decode.all({ buffer }));
    } catch (error) {
      throw toBadRequest(error);
    }
    try {
      const first = images[0];
      // Se miran las dimensiones antes de decodificar: una bomba no llega a reservar memoria.
      if (!first || first.width * first.height > MAX_INPUT_PIXELS) throw new BadRequestException(IMAGE_ERRORS.tooLarge);
      const { width, height, data } = await withTimeout(first.decode()).catch(error => {
        throw toBadRequest(error);
      });
      // libheif ya aplica la rotación del contenedor (`irot`): los píxeles vienen derechos.
      const image = sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { raw: { width, height, channels: 4 } });
      return { image, width, height };
    } finally {
      images.dispose?.();
    }
  }

  private async encode(
    source: Sharp,
    profile: ImageProfile,
    options: ProcessOptions,
  ): Promise<Pick<ProcessedImage, 'image' | 'thumbnail'>> {
    // `.rotate()` sin ángulo aplica la orientación EXIF; después sharp descarta todos los metadatos
    // (no se llama a `withMetadata`/`keepExif`) salvo el perfil de color, convertido a sRGB.
    const upright = source.rotate();

    const longSide = profile === 'avatar' ? 512 : profile === 'logo' ? 1024 : options.maxLongSidePx ?? DEFAULT_MAX_LONG_SIDE_PX;
    const resized = upright
      .clone()
      .resize({ width: longSide, height: longSide, fit: 'inside', withoutEnlargement: true })
      .withIccProfile('srgb')
      .timeout({ seconds: PROCESS_TIMEOUT_SECONDS });

    const image = profile === 'logo'
      ? await toFile(resized.png({ compressionLevel: 9, adaptiveFiltering: true }), '.png')
      : await toFile(resized.webp({ quality: PHOTO_WEBP_QUALITY, effort: 4 }), '.webp');

    if (profile !== 'photo') return { image };

    const thumbnail = await toFile(
      upright
        .clone()
        .resize({ width: THUMBNAIL_LONG_SIDE_PX, height: THUMBNAIL_LONG_SIDE_PX, fit: 'inside', withoutEnlargement: true })
        .withIccProfile('srgb')
        .webp({ quality: 75, effort: 4 })
        .timeout({ seconds: PROCESS_TIMEOUT_SECONDS }),
      '.webp',
    );
    return { image, thumbnail };
  }
}

interface OpenedImage {
  readonly image: Sharp;
  readonly width: number;
  readonly height: number;
}

interface HeicImage {
  readonly width: number;
  readonly height: number;
  decode(): Promise<{ width: number; height: number; data: Uint8ClampedArray }>;
}
interface HeicDecode {
  all(input: { buffer: Buffer }): Promise<HeicImage[] & { dispose?: () => void }>;
}

async function toFile(pipeline: Sharp, extension: '.webp' | '.png'): Promise<ProcessedImageFile> {
  const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
  return {
    buffer: data,
    width: info.width,
    height: info.height,
    sizeBytes: data.length,
    extension,
    contentType: extension === '.png' ? 'image/png' : 'image/webp',
  };
}

async function readHeader(input: ImageInput): Promise<Buffer> {
  if (input.buffer) return input.buffer.subarray(0, SIGNATURE_BYTES);
  const handle = await fs.open(input.path!, 'r');
  try {
    const buffer = Buffer.alloc(SIGNATURE_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, SIGNATURE_BYTES, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** Solo la fecha de captura y las coordenadas GPS; nunca falla (son datos opcionales). */
async function readExif(input: ImageInput, timezone: string): Promise<Pick<ProcessedImage, 'takenAt' | 'latitude' | 'longitude'>> {
  try {
    const data = await exifr.parse(input.buffer ?? input.path!, {
      pick: ['DateTimeOriginal', 'CreateDate', 'OffsetTimeOriginal', 'OffsetTime', 'GPSLatitude', 'GPSLatitudeRef', 'GPSLongitude', 'GPSLongitudeRef'],
      gps: true,
      reviveValues: false, // la fecha cruda: exifr la leería en la zona del proceso (UTC)
    });
    if (!data) return {};
    const takenAt = exifDate(data.DateTimeOriginal ?? data.CreateDate, data.OffsetTimeOriginal ?? data.OffsetTime, timezone);
    const valid = (v: unknown, max: number) => typeof v === 'number' && isFinite(v) && Math.abs(v) <= max;
    const hasGps = valid(data.latitude, 90) && valid(data.longitude, 180) && !(data.latitude === 0 && data.longitude === 0);
    return {
      ...(takenAt ? { takenAt } : {}),
      ...(hasGps ? { latitude: data.latitude, longitude: data.longitude } : {}),
    };
  } catch {
    return {};
  }
}

/**
 * `2026:12:01 14:30:15` es la hora local de la cámara, sin zona. Se usa el desfase que trae la foto
 * (`OffsetTimeOriginal`, p. ej. `-04:00`) o, si no trae, el de `timezone`.
 */
export function exifDate(raw: unknown, offset: unknown, timezone: string): Date | undefined {
  const match = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(raw ?? ''));
  if (!match) return undefined;
  const [, y, mo, d, h, mi, se] = match;
  const local = `${y}-${mo}-${d}T${h}:${mi}:${se}`;
  const given = typeof offset === 'string' && /^[+-]\d{2}:\d{2}$/.test(offset.trim()) ? offset.trim() : undefined;
  const asUtc = new Date(`${local}Z`);
  if (isNaN(asUtc.getTime())) return undefined;
  const zone = isValidTimezone(timezone) ? timezone : getAppTimezone();
  const date = new Date(`${local}${given ?? utcOffsetOf(zone, asUtc)}`);
  // Fechas sin sentido (cámara sin hora configurada: 0000:00:00, o del futuro lejano).
  if (isNaN(date.getTime()) || date.getUTCFullYear() < 1990 || date.getTime() > Date.now() + 86_400_000) return undefined;
  return date;
}

function withTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new BadRequestException(IMAGE_ERRORS.timeout)), PROCESS_TIMEOUT_SECONDS * 1000);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Traduce los errores de libvips/libheif a un 400 en castellano (sin filtrar detalles internos). */
function toBadRequest(error: unknown): Error {
  if (error instanceof BadRequestException) return error;
  const message = String((error as Error)?.message ?? error).toLowerCase();
  if (message.includes('pixel limit')) return new BadRequestException(IMAGE_ERRORS.tooLarge);
  if (message.includes('timeout')) return new BadRequestException(IMAGE_ERRORS.timeout);
  if (message.includes('unsupported image format') || message.includes('not a heic') || message.includes('heif image not found')) {
    return new BadRequestException(IMAGE_ERRORS.notImage);
  }
  return new BadRequestException(IMAGE_ERRORS.damaged);
}

/** Entrada del procesador a partir del archivo de multer (en disco con `ImageUpload`, o en memoria). */
export function imageInputFrom(file: Express.Multer.File | undefined): ImageInput {
  if (!file) return {};
  return file.path ? { path: file.path, originalName: file.originalname } : { buffer: file.buffer, originalName: file.originalname };
}

/** Nombre nuevo y único con la extensión de la imagen ya procesada: `croquis_<uuid>.webp`. */
export function processedFileName(prefix: string, file: ProcessedImageFile, suffix = ''): string {
  return `${prefix}_${randomUUID()}${suffix}${file.extension}`;
}
