# Muestras reales de imágenes (T8.2 / T8.9)

Archivos reales que no se pueden generar en las pruebas. Las demás muestras de la batería (JPEG de
cámara de ~30 MB con EXIF, PNG con transparencia, TIFF, AVIF, GIF animado, JPEG truncado,
«políglota», bomba de píxeles, SVG con script, HTML/PDF renombrados) se generan en
`src/common/services/images/image-processing.service.spec.ts`, para no guardar archivos grandes en git.
La misma batería se sube al endpoint real en `front-sci/e2e/tests/33-image-battery-api.spec.ts` (T8.9).

| Archivo | Qué es | Origen |
|:---|:---|:---|
| `libheif-example.heic` | HEIC (HEVC) de 1280 × 854 | Ejemplo de [libheif](https://github.com/strukturag/libheif) (`examples/example.heic`) |
| `CanonRaw.cr2` | RAW de Canon (TIFF con marca `CR`) | Imágenes de prueba de [ExifTool](https://github.com/exiftool/exiftool) (`t/images/`): RAW reales recortados por su autor |
| `CanonRaw.cr3` | RAW de Canon (ISO BMFF `crx `) | ídem |
| `DNG.dng` | DNG (TIFF con `DNGVersion`) | ídem |
| `Nikon.nef` | RAW de Nikon (TIFF común con `SubIFDs`) | ídem |
| `Panasonic.rw2` | RAW de Panasonic (`IIU\0`) | ídem |
| `FujiFilm.raf` | RAW de Fujifilm (`FUJIFILMCCD-RAW`) | ídem |

Descargadas el 2026-12-09. Se usan solo como datos de prueba; no forman parte de la aplicación.
