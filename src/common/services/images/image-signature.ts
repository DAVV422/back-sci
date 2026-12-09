import * as path from 'path';

/** Formatos que el procesador acepta (detectados por los primeros bytes, nunca por la extensión). */
export type AcceptedImageFormat = 'jpeg' | 'png' | 'webp' | 'heic' | 'avif' | 'tiff' | 'gif';

/** Por qué se rechaza un archivo antes de intentar decodificarlo. */
export type RejectedImageKind = 'raw' | 'svg' | 'unknown';

/** `format` si se acepta; `reason` si se rechaza. */
export interface ImageSignature {
  readonly accepted: boolean;
  readonly format?: AcceptedImageFormat;
  readonly reason?: RejectedImageKind;
}

/** Bytes que hacen falta para reconocer cualquiera de los formatos (cabecera TIFF incluida). */
export const SIGNATURE_BYTES = 4096;

/** Extensiones de los RAW de cámara más comunes: varios son TIFF por dentro (NEF, ARW, DNG…). */
const RAW_EXTENSIONS = new Set([
  '.cr2', '.cr3', '.crw', '.nef', '.nrw', '.arw', '.srf', '.sr2', '.dng', '.orf', '.rw2', '.raf',
  '.pef', '.srw', '.3fr', '.erf', '.kdc', '.mrw', '.x3f', '.iiq', '.raw', '.rwl',
]);

/** Marcas ISO BMFF (`ftyp`) de HEIC/HEIF: iPhone y muchos Android. */
const HEVC_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'hevm', 'hevs']);
const HEIF_GENERIC_BRANDS = new Set(['mif1', 'msf1', 'mif2']);
const AVIF_BRANDS = new Set(['avif', 'avis']);
/** Marcas ISO BMFF de RAW (Canon CR3). */
const RAW_BRANDS = new Set(['crx ']);

/** Etiqueta TIFF `DNGVersion`: presente en todo DNG. */
const TIFF_TAG_DNG_VERSION = 0xc612;
const TIFF_TAG_SUB_IFDS = 0x014a;
const TIFF_TAG_MAKE = 0x010f;
const CAMERA_MAKERS = /^(nikon|sony|canon|pentax|ricoh|olympus|om digital|panasonic|leica|fujifilm|samsung|hasselblad|phase one|sigma|minolta|konica)/i;

const ascii = (buffer: Buffer, start: number, end: number) =>
  buffer.length >= end ? buffer.toString('latin1', start, end) : '';

/**
 * Reconoce el formato real por la firma de los primeros bytes. `originalName` solo se usa para
 * dar el mensaje correcto a un RAW cuyo contenedor es un TIFF común (NEF, ARW…): nunca para aceptar.
 */
export function detectImageSignature(header: Buffer, originalName?: string): ImageSignature {
  const ext = path.extname(originalName ?? '').toLowerCase();
  const accept = (format: AcceptedImageFormat): ImageSignature => ({ accepted: true, format });
  const reject = (reason: RejectedImageKind): ImageSignature => ({ accepted: false, reason });

  if (!header || header.length < 12) return reject('unknown');

  if (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) return accept('jpeg');
  if (header.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return accept('png');
  if (ascii(header, 0, 4) === 'RIFF' && ascii(header, 8, 12) === 'WEBP') return accept('webp');
  if (ascii(header, 0, 6) === 'GIF87a' || ascii(header, 0, 6) === 'GIF89a') return accept('gif');

  // RAW con firma propia.
  if (ascii(header, 0, 15) === 'FUJIFILMCCD-RAW') return reject('raw'); // RAF
  const tiffStart = ascii(header, 0, 4);
  if (tiffStart === 'IIRO' || tiffStart === 'IIRS' || tiffStart === 'MMOR' || tiffStart === 'IIU\0') return reject('raw'); // ORF, RW2

  if (ascii(header, 4, 8) === 'ftyp') {
    const brands = isoBrands(header);
    if (brands.some(b => RAW_BRANDS.has(b))) return reject('raw');
    const major = brands[0];
    if (AVIF_BRANDS.has(major)) return accept('avif');
    if (brands.some(b => HEVC_BRANDS.has(b))) return accept('heic');
    // `mif1`/`msf1` son genéricos (HEIF): si entre las compatibles figura AVIF, es AVIF.
    if (brands.some(b => AVIF_BRANDS.has(b))) return accept('avif');
    if (HEIF_GENERIC_BRANDS.has(major)) return accept('heic');
    return reject('unknown');
  }

  if (tiffStart === 'II*\0' || tiffStart === 'MM\0*') {
    if (ascii(header, 8, 10) === 'CR') return reject('raw'); // CR2
    if (RAW_EXTENSIONS.has(ext) || tiffHasTag(header, TIFF_TAG_DNG_VERSION)) return reject('raw');
    // NEF, ARW, PEF…: TIFF de una cámara con sub-imágenes (la RAW y sus vistas previas).
    if (tiffHasTag(header, TIFF_TAG_SUB_IFDS) && CAMERA_MAKERS.test(tiffMake(header))) return reject('raw');
    return accept('tiff');
  }

  if (RAW_EXTENSIONS.has(ext)) return reject('raw');
  if (looksLikeSvg(header) || ext === '.svg' || ext === '.svgz') return reject('svg');
  return reject('unknown');
}

/** Marca principal y compatibles de la caja `ftyp` (ISO BMFF). */
function isoBrands(header: Buffer): string[] {
  const size = header.readUInt32BE(0);
  const end = Math.min(size >= 16 ? size : 16, header.length);
  const brands = [ascii(header, 8, 12)];
  for (let offset = 16; offset + 4 <= end; offset += 4) brands.push(ascii(header, offset, offset + 4));
  return brands;
}

/** Entradas del primer directorio (IFD0) de un TIFF, dentro de los bytes leídos. */
function tiffEntries(header: Buffer): Array<{ tag: number; read: () => string }> {
  const entries: Array<{ tag: number; read: () => string }> = [];
  try {
    const little = header[0] === 0x49;
    const u16 = (o: number) => (little ? header.readUInt16LE(o) : header.readUInt16BE(o));
    const u32 = (o: number) => (little ? header.readUInt32LE(o) : header.readUInt32BE(o));
    const ifd = u32(4);
    if (ifd + 2 > header.length) return entries;
    const count = u16(ifd);
    for (let i = 0; i < count; i++) {
      const entry = ifd + 2 + i * 12;
      if (entry + 12 > header.length) break;
      entries.push({
        tag: u16(entry),
        // Valor ASCII (tipo 2): en la propia entrada si cabe en 4 bytes; si no, en su desplazamiento.
        read: () => {
          const length = u32(entry + 4);
          const offset = length > 4 ? u32(entry + 8) : entry + 8;
          return offset + length <= header.length ? header.toString('latin1', offset, offset + length).replace(/\0+$/, '') : '';
        },
      });
    }
  } catch {
    return entries;
  }
  return entries;
}

function tiffHasTag(header: Buffer, tag: number): boolean {
  return tiffEntries(header).some(e => e.tag === tag);
}

function tiffMake(header: Buffer): string {
  return tiffEntries(header).find(e => e.tag === TIFF_TAG_MAKE)?.read() ?? '';
}

/** Un SVG (o cualquier XML/HTML con `<svg`) puede llevar scripts: nunca se procesa. */
function looksLikeSvg(header: Buffer): boolean {
  const text = header.toString('utf8', 0, Math.min(header.length, 1024)).replace(/^﻿/, '').trimStart().toLowerCase();
  return text.startsWith('<') && text.includes('<svg');
}
