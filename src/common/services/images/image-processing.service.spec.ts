import { BadRequestException } from '@nestjs/common';
import { promises as fs, readFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { deflateSync } from 'zlib';
import { IMAGE_ERRORS, ImageProcessingService, MAX_INPUT_PIXELS, exifDate } from './image-processing.service';
import { detectImageSignature } from './image-signature';
import { WeightedSemaphore } from './weighted-semaphore';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const sharp: typeof import('sharp').default = require('sharp');

/** Muestras reales (ver test/fixtures/images/README.md). Las demás se generan aquí. */
const FIXTURES = path.resolve(__dirname, '../../../../test/fixtures/images');
const fixture = (name: string) => readFileSync(path.join(FIXTURES, name));

/** Foto «de cámara»: ruido (comprime mal, como una foto real), EXIF con orientación 6, fecha y GPS. */
async function cameraJpeg(width: number, height: number, quality: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: '#7a6', noise: { type: 'gaussian', mean: 120, sigma: 60 } } })
    .jpeg({ quality })
    .withMetadata({ orientation: 6 })
    .withExifMerge({
      IFD0: { Make: 'Canon', Model: 'EOS R5' },
      IFD2: { DateTimeOriginal: '2026:12:01 14:30:15' },
      IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '17/1 47/1 0/1', GPSLongitudeRef: 'W', GPSLongitude: '63/1 10/1 48/1' },
    })
    .toBuffer();
}

/** CRC-32 de PNG (los tipos de Node 20 aún no traen `zlib.crc32`). */
function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), data])), 0);
  return Buffer.concat([length, Buffer.from(type), data, crc]);
}

/** «Bomba»: PNG que declara `width × height` y pesa unos pocos bytes (solo la primera fila). */
function pngBomb(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8); // 8 bits, RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(Buffer.alloc(width * 3 + 1))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function expectRejected(promise: Promise<unknown>, message: string): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(BadRequestException);
  await expect(promise).rejects.toThrow(message);
}

describe('ImageProcessingService', () => {
  const service = new ImageProcessingService();
  jest.setTimeout(60_000);

  describe('acepta fotos de celulares y cámaras', () => {
    it('JPEG de cámara de ~30 MB desde disco: WebP a 2560 px, derecho, sin EXIF, con fecha y GPS aparte', async () => {
      const big = await cameraJpeg(6000, 4000, 100);
      expect(big.length).toBeGreaterThan(20 * 1024 * 1024);
      const tmp = path.join(os.tmpdir(), `sci-spec-${Date.now()}.jpg`);
      await fs.writeFile(tmp, big);
      try {
        const result = await service.process({ path: tmp, originalName: 'IMG_0001.JPG' }, 'photo');
        // Orientación 6: la foto apaisada se guarda vertical.
        expect([result.image.width, result.image.height]).toEqual([1707, 2560]);
        expect(result.image.contentType).toBe('image/webp');
        expect(result.originalFormat).toBe('jpeg');
        expect(result.originalSizeBytes).toBe(big.length);
        expect(result.image.sizeBytes).toBeLessThan(big.length / 4);
        // Sin desfase en la foto: hora de Bolivia (UTC-4).
        expect(result.takenAt?.toISOString()).toBe('2026-12-01T18:30:15.000Z');
        expect(result.latitude).toBeCloseTo(-17.78, 2);
        expect(result.longitude).toBeCloseTo(-63.18, 2);

        const saved = await sharp(result.image.buffer).metadata();
        expect(saved.format).toBe('webp');
        expect(saved.exif).toBeUndefined();
        expect(saved.orientation).toBeUndefined();
        expect(result.thumbnail).toMatchObject({ width: 320, height: 480, contentType: 'image/webp' });
      } finally {
        await fs.unlink(tmp).catch(() => undefined);
      }
    });

    it('foto de Android de 50 MP (~13 MB, escena de detalle medio): 2560 px y menos de 1 MB', async () => {
      // Textura de baja frecuencia ampliada + grano leve: comprime como una foto, no como ruido puro.
      // Con muchísimo detalle (vegetación tupida, ISO alto) el WebP llega a ~2 MB: ver docs/sistema.
      const scene = await sharp({ create: { width: 255, height: 191, channels: 3, background: '#6a8', noise: { type: 'gaussian', mean: 120, sigma: 50 } } }).png().toBuffer();
      const grain = await sharp({ create: { width: 8160, height: 6120, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 4 } } }).png().toBuffer();
      const android = await sharp(scene).resize(8160, 6120, { kernel: 'cubic' }).composite([{ input: grain, blend: 'overlay' }]).jpeg({ quality: 95 }).toBuffer();
      expect(android.length).toBeGreaterThan(10 * 1024 * 1024);

      const result = await service.process({ buffer: android, originalName: 'IMG_20261209_103015.jpg' }, 'photo');
      expect([result.image.width, result.image.height]).toEqual([2560, 1920]);
      expect(result.image.sizeBytes).toBeLessThan(1024 * 1024);
    });

    it('HEIC (libheif, decodificado aparte): WebP con miniatura', async () => {
      const result = await service.process({ buffer: fixture('libheif-example.heic'), originalName: 'IMG_2041.HEIC' }, 'photo');
      expect(result.originalFormat).toBe('heic');
      expect([result.image.width, result.image.height]).toEqual([1280, 854]);
      expect((await sharp(result.image.buffer).metadata()).format).toBe('webp');
      expect(result.thumbnail!.width).toBe(480);
    });

    it('PNG con transparencia: WebP que conserva el canal alfa', async () => {
      const png = await sharp({ create: { width: 300, height: 200, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.3 } } }).png().toBuffer();
      const result = await service.process({ buffer: png, originalName: 'captura.png' }, 'photo');
      const saved = await sharp(result.image.buffer).metadata();
      expect(saved.format).toBe('webp');
      expect(saved.hasAlpha).toBe(true);
    });

    it.each([
      ['TIFF', 'tiff', (s: ReturnType<typeof sharp>) => s.tiff()],
      ['AVIF', 'avif', (s: ReturnType<typeof sharp>) => s.avif()],
      ['WebP', 'webp', (s: ReturnType<typeof sharp>) => s.webp()],
    ])('%s', async (_name, format, encode) => {
      const input = await encode(sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#357' } })).toBuffer();
      const result = await service.process({ buffer: input, originalName: `foto.${format}` }, 'photo');
      expect(result.originalFormat).toBe(format);
      expect([result.image.width, result.image.height]).toEqual([2560, 1707]);
    });

    it('GIF animado: se guarda el primer cuadro', async () => {
      const frame = (color: string) => sharp({ create: { width: 120, height: 90, channels: 3, background: color } }).png().toBuffer();
      const gif = await sharp([await frame('#f00'), await frame('#00f')], { join: { animated: true } }).gif().toBuffer();
      expect((await sharp(gif).metadata()).pages).toBe(2);

      const result = await service.process({ buffer: gif, originalName: 'anim.gif' }, 'photo');
      expect([result.image.width, result.image.height]).toEqual([120, 90]);
      const { data } = await sharp(result.image.buffer).raw().toBuffer({ resolveWithObject: true });
      expect(data[0]).toBeGreaterThan(200); // rojo: el primer cuadro
      expect(data[2]).toBeLessThan(50);
    });

    it('una foto chica de WhatsApp no se agranda', async () => {
      const small = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#ccc' } }).jpeg({ quality: 60 }).toBuffer();
      const result = await service.process({ buffer: small, originalName: 'IMG-20261201-WA0003.jpg' }, 'photo');
      expect([result.image.width, result.image.height]).toEqual([800, 600]);
      expect([result.thumbnail!.width, result.thumbnail!.height]).toEqual([480, 360]);
    });

    it('respeta el lado mayor configurado por el suadmin', async () => {
      const input = await sharp({ create: { width: 4000, height: 3000, channels: 3, background: '#123' } }).jpeg().toBuffer();
      const result = await service.process({ buffer: input }, 'photo', { maxLongSidePx: 1024 });
      expect([result.image.width, result.image.height]).toEqual([1024, 768]);
    });

    it('un JPEG «políglota» (imagen + script al final) se acepta y el script no sobrevive', async () => {
      const jpeg = await sharp({ create: { width: 200, height: 200, channels: 3, background: '#0a0' } }).jpeg().toBuffer();
      const polyglot = Buffer.concat([jpeg, Buffer.from('<script>alert(document.cookie)</script><?php system($_GET["c"]); ?>')]);
      const result = await service.process({ buffer: polyglot, originalName: 'foto.jpg' }, 'photo');
      const saved = result.image.buffer.toString('latin1');
      expect(saved).not.toContain('<script>');
      expect(saved).not.toContain('<?php');
    });
  });

  describe('perfiles', () => {
    it('croquis: WebP sin miniatura', async () => {
      const input = await sharp({ create: { width: 4000, height: 3000, channels: 3, background: '#fff' } }).png().toBuffer();
      const result = await service.process({ buffer: input }, 'croquis');
      expect(result.thumbnail).toBeUndefined();
      expect([result.image.width, result.image.height, result.image.contentType]).toEqual([2560, 1920, 'image/webp']);
    });

    it('avatar: WebP de 512 px', async () => {
      const input = await sharp({ create: { width: 2000, height: 2000, channels: 3, background: '#a00' } }).jpeg().toBuffer();
      const result = await service.process({ buffer: input }, 'avatar');
      expect([result.image.width, result.image.contentType]).toEqual([512, 'image/webp']);
    });

    it('logo: PNG de 1024 px que conserva la transparencia', async () => {
      const input = await sharp({ create: { width: 2048, height: 1024, channels: 4, background: { r: 0, g: 0, b: 255, alpha: 0 } } }).png().toBuffer();
      const result = await service.process({ buffer: input }, 'logo');
      const saved = await sharp(result.image.buffer).metadata();
      expect([saved.format, saved.width, saved.height, saved.hasAlpha]).toEqual(['png', 1024, 512, true]);
    });
  });

  describe('rechaza con un mensaje en castellano', () => {
    it('un JPEG truncado a la mitad', async () => {
      const jpeg = await cameraJpeg(1200, 900, 90);
      await expectRejected(service.process({ buffer: jpeg.subarray(0, jpeg.length / 2), originalName: 'cortada.jpg' }, 'photo'), IMAGE_ERRORS.damaged);
    });

    it.each([
      ['HTML renombrado', '<!doctype html><html><script>alert(1)</script></html>', 'foto.jpg'],
      ['PHP renombrado', '<?php system($_GET["c"]); ?>', 'foto.jpg'],
      ['PDF', '%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj', 'informe.pdf'],
      ['texto plano', 'hola, esto no es una imagen', 'foto.png'],
    ])('%s', async (_name, content, originalName) => {
      await expectRejected(service.process({ buffer: Buffer.from(content), originalName }, 'photo'), IMAGE_ERRORS.notImage);
    });

    it('un SVG con script', async () => {
      const svg = '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><script>alert(1)</script></svg>';
      await expectRejected(service.process({ buffer: Buffer.from(svg), originalName: 'logo.svg' }, 'logo'), IMAGE_ERRORS.svg);
    });

    it.each(['CanonRaw.cr2', 'CanonRaw.cr3', 'DNG.dng', 'Nikon.nef', 'Panasonic.rw2', 'FujiFilm.raf'])(
      'RAW %s, aunque lo renombren a .jpg',
      async name => {
        await expectRejected(service.process({ buffer: fixture(name), originalName: name }, 'photo'), IMAGE_ERRORS.raw);
        await expectRejected(service.process({ buffer: fixture(name), originalName: 'foto.jpg' }, 'photo'), IMAGE_ERRORS.raw);
      },
    );

    it('una imagen de 20 000 × 20 000 px, sin decodificarla', async () => {
      const before = process.memoryUsage().rss;
      await expectRejected(service.process({ buffer: pngBomb(20_000, 20_000), originalName: 'bomba.png' }, 'photo'), IMAGE_ERRORS.tooLarge);
      expect(20_000 * 20_000).toBeGreaterThan(MAX_INPUT_PIXELS);
      expect(process.memoryUsage().rss - before).toBeLessThan(200 * 1024 * 1024);
    });

    it('una imagen de menos de 64 px', async () => {
      const tiny = await sharp({ create: { width: 40, height: 400, channels: 3, background: '#000' } }).png().toBuffer();
      await expectRejected(service.process({ buffer: tiny }, 'photo'), IMAGE_ERRORS.tooSmall(64));
    });

    it('sin archivo', async () => {
      await expectRejected(service.process({}, 'photo'), IMAGE_ERRORS.missing);
    });
  });
});

describe('exifDate', () => {
  it('usa el desfase de la foto si lo trae y, si no, la zona indicada', () => {
    expect(exifDate('2026:12:01 14:30:15', '-03:00', 'America/La_Paz')?.toISOString()).toBe('2026-12-01T17:30:15.000Z');
    expect(exifDate('2026:12:01 14:30:15', undefined, 'America/La_Paz')?.toISOString()).toBe('2026-12-01T18:30:15.000Z');
    expect(exifDate('2026:12:01 14:30:15', undefined, 'America/Lima')?.toISOString()).toBe('2026-12-01T19:30:15.000Z');
  });

  it('descarta fechas vacías o sin sentido', () => {
    expect(exifDate('0000:00:00 00:00:00', undefined, 'America/La_Paz')).toBeUndefined();
    expect(exifDate(undefined, undefined, 'America/La_Paz')).toBeUndefined();
    expect(exifDate('2999:01:01 00:00:00', undefined, 'America/La_Paz')).toBeUndefined();
  });
});

describe('detectImageSignature', () => {
  it('reconoce HEIC por su caja ftyp aunque la extensión diga otra cosa', () => {
    expect(detectImageSignature(fixture('libheif-example.heic'), 'foto.png')).toEqual({ accepted: true, format: 'heic' });
  });

  it('un TIFF común de escáner se acepta; uno de cámara con sub-imágenes es RAW', () => {
    const tiff = Buffer.alloc(64);
    tiff.write('II*\0', 0, 'latin1');
    tiff.writeUInt32LE(8, 4);
    tiff.writeUInt16LE(0, 8);
    expect(detectImageSignature(tiff, 'escaneo.tif')).toEqual({ accepted: true, format: 'tiff' });
    expect(detectImageSignature(fixture('Nikon.nef'), 'foto.tif')).toEqual({ accepted: false, reason: 'raw' });
  });
});

describe('WeightedSemaphore', () => {
  it('no deja pasar más de la capacidad y respeta el orden de llegada', async () => {
    const semaphore = new WeightedSemaphore(2);
    let running = 0;
    let peak = 0;
    const order: string[] = [];
    const task = (name: string, weight: number) =>
      semaphore.run(weight, async () => {
        running += weight;
        peak = Math.max(peak, running);
        order.push(name);
        await new Promise(r => setTimeout(r, 10));
        running -= weight;
      });

    await Promise.all([task('a', 1), task('b', 1), task('heic', 2), task('c', 1)]);
    expect(peak).toBe(2);
    expect(order).toEqual(['a', 'b', 'heic', 'c']);
  });

  it('libera el lugar aunque la tarea falle', async () => {
    const semaphore = new WeightedSemaphore(1);
    await expect(semaphore.run(1, async () => { throw new Error('x'); })).rejects.toThrow('x');
    await expect(semaphore.run(1, async () => 'ok')).resolves.toBe('ok');
  });
});
