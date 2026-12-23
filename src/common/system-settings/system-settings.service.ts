import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SystemSettingEntity } from './system-setting.entity';

/** Parámetros de las imágenes de la emergencia (fase 8). */
export interface ImageSettings {
  /** Imágenes que se pueden subir por emergencia (no cuentan las que borró quien las subió). */
  readonly uploadLimitPerEmergency: number;
  /** Imágenes oficiales por emergencia. */
  readonly officialLimitPerEmergency: number;
  /** Días desde que se finaliza o cancela la emergencia hasta borrar las no oficiales. */
  readonly purgeAfterDays: number;
  /** Lado mayor (px) con que se guardan las fotos y los croquis. */
  readonly maxLongSidePx: number;
}

/** Notas de voz (T5.4). */
export interface AiSettings {
  /** Una nota más larga no se analiza con IA: queda solo para escuchar. 0 = sin límite. */
  readonly maxAudioSeconds: number;
}

export interface SystemSettings {
  readonly images: ImageSettings;
  readonly ai: AiSettings;
}

/** 90 s: una nota de terreno dura de 15 a 60. 0 desactiva el límite; si no, de 10 s a una hora. */
export const AI_MAX_AUDIO_SECONDS = { default: 90, min: 10, max: 3600, key: 'ai.maxAudioSeconds' } as const;
const validAudioLimit = (value: unknown): value is number =>
  Number.isInteger(value) && (value === 0 || ((value as number) >= AI_MAX_AUDIO_SECONDS.min && (value as number) <= AI_MAX_AUDIO_SECONDS.max));

/** Rango válido de cada parámetro numérico. */
interface NumericDefinition {
  readonly default: number;
  readonly min: number;
  readonly max: number;
  readonly label: string;
}

export const IMAGE_SETTING_DEFINITIONS: Record<keyof ImageSettings, NumericDefinition> = {
  uploadLimitPerEmergency: { default: 50, min: 1, max: 500, label: 'El máximo de imágenes por emergencia' },
  officialLimitPerEmergency: { default: 10, min: 1, max: 100, label: 'El máximo de imágenes oficiales' },
  purgeAfterDays: { default: 15, min: 1, max: 365, label: 'Los días hasta borrar las no oficiales' },
  maxLongSidePx: { default: 2560, min: 1024, max: 6000, label: 'El lado mayor de la imagen guardada' },
};

const IMAGE_KEYS = Object.keys(IMAGE_SETTING_DEFINITIONS) as (keyof ImageSettings)[];
const storageKey = (key: keyof ImageSettings) => `images.${key}`;

export const DEFAULT_SYSTEM_SETTINGS: SystemSettings = {
  images: Object.fromEntries(IMAGE_KEYS.map(k => [k, IMAGE_SETTING_DEFINITIONS[k].default])) as unknown as ImageSettings,
  ai: { maxAudioSeconds: AI_MAX_AUDIO_SECONDS.default },
};

/** Límites de imágenes vigentes para una emergencia (los suyos o los del sistema). */
export interface EmergencyImageLimits {
  readonly uploadLimit: number;
  readonly officialLimit: number;
  /** El suadmin fijó límites propios para esta emergencia. */
  readonly customUploadLimit: boolean;
  readonly customOfficialLimit: boolean;
  readonly purgeAfterDays: number;
  /** Cuándo se borran las no oficiales; `null` mientras la emergencia siga abierta. */
  readonly purgeAt: Date | null;
}

/**
 * Parámetros del sistema (solo el suadmin). Se leen mucho (cada subida de imagen) y cambian muy
 * poco: se guardan en caché en memoria y la caché se vacía al editarlos. Hay un proceso por
 * institución, así que no hace falta una caché compartida.
 */
@Injectable()
export class SystemSettingsService {
  private readonly logger = new Logger('SystemSettingsService');
  private cache: { settings: SystemSettings; updatedAt: Date | null } | null = null;

  constructor(
    @InjectRepository(SystemSettingEntity)
    private readonly repository: Repository<SystemSettingEntity>,
  ) {}

  async get(): Promise<SystemSettings> {
    return (await this.load()).settings;
  }

  async getImageSettings(): Promise<ImageSettings> {
    return (await this.get()).images;
  }

  /** Segundos máximos de una nota para analizarla con IA, o `null` si no hay límite. */
  async getAudioLimitSeconds(): Promise<number | null> {
    return (await this.get()).ai.maxAudioSeconds || null;
  }

  /** Con la fecha de la última edición, para la pantalla del suadmin. */
  async getWithMeta(): Promise<SystemSettings & { updatedAt: Date | null }> {
    const { settings, updatedAt } = await this.load();
    return { ...settings, updatedAt };
  }

  /** Cambia solo los valores indicados. Valida rangos y que las oficiales no superen las subidas. */
  async update(changes: { images?: Partial<ImageSettings>; ai?: Partial<AiSettings> }, userId: string): Promise<SystemSettings & { updatedAt: Date | null }> {
    const current = await this.getImageSettings();
    const images = { ...current, ...stripUndefined(changes.images ?? {}) };
    for (const key of IMAGE_KEYS) assertInRange(key, images[key]);
    if (images.officialLimitPerEmergency > images.uploadLimitPerEmergency) {
      throw new BadRequestException('Las imágenes oficiales no pueden superar el máximo de imágenes por emergencia.');
    }

    const audioLimit = changes.ai?.maxAudioSeconds;
    if (audioLimit !== undefined && !validAudioLimit(audioLimit)) {
      throw new BadRequestException(
        `El límite de análisis de notas de voz debe ser 0 (sin límite) o un número entero entre ${AI_MAX_AUDIO_SECONDS.min} y ${AI_MAX_AUDIO_SECONDS.max} segundos.`,
      );
    }

    const changed: { key: string; value: number }[] = IMAGE_KEYS.filter(k => images[k] !== current[k]).map(k => ({
      key: storageKey(k),
      value: images[k],
    }));
    if (audioLimit !== undefined && audioLimit !== (await this.get()).ai.maxAudioSeconds) {
      changed.push({ key: AI_MAX_AUDIO_SECONDS.key, value: audioLimit });
    }
    if (changed.length) {
      await this.repository.save(
        changed.map(({ key, value }) => this.repository.create({ key, value, updatedBy: { id: userId } as never })),
      );
      this.logger.log(`[update] Parámetros cambiados por ${userId}: ${changed.map(({ key, value }) => `${key}=${value}`).join(', ')}`);
    }
    this.cache = null;
    return this.getWithMeta();
  }

  /** Límites vigentes de una emergencia: los suyos si el suadmin los fijó; si no, los del sistema. */
  async limitsFor(emergency: {
    imageUploadLimit?: number | null;
    imageOfficialLimit?: number | null;
    imagesPurgeAt?: Date | null;
  }): Promise<EmergencyImageLimits> {
    const images = await this.getImageSettings();
    const ownUpload = emergency.imageUploadLimit ?? null;
    const ownOfficial = emergency.imageOfficialLimit ?? null;
    const uploadLimit = ownUpload ?? images.uploadLimitPerEmergency;
    return {
      uploadLimit,
      // Si la emergencia baja su máximo de subidas por debajo del de oficiales heredado, el de
      // oficiales baja con él: nunca puede haber más oficiales que imágenes.
      officialLimit: ownOfficial ?? Math.min(images.officialLimitPerEmergency, uploadLimit),
      customUploadLimit: ownUpload !== null,
      customOfficialLimit: ownOfficial !== null,
      purgeAfterDays: images.purgeAfterDays,
      purgeAt: emergency.imagesPurgeAt ?? null,
    };
  }

  /** Vacía la caché (pruebas o cambios hechos fuera del servicio). */
  invalidate(): void {
    this.cache = null;
  }

  private async load(): Promise<{ settings: SystemSettings; updatedAt: Date | null }> {
    if (this.cache) return this.cache;
    const rows = await this.repository.find();
    const byKey = new Map(rows.map(r => [r.key, r]));
    const images = { ...DEFAULT_SYSTEM_SETTINGS.images } as Record<keyof ImageSettings, number>;
    for (const key of IMAGE_KEYS) {
      const value = Number(byKey.get(storageKey(key))?.value);
      const def = IMAGE_SETTING_DEFINITIONS[key];
      // Un valor guardado fuera de rango (edición a mano en la base) no rompe nada: vale el defecto.
      if (Number.isInteger(value) && value >= def.min && value <= def.max) images[key] = value;
    }
    const storedLimit = Number(byKey.get(AI_MAX_AUDIO_SECONDS.key)?.value);
    const ai = { maxAudioSeconds: validAudioLimit(storedLimit) ? storedLimit : AI_MAX_AUDIO_SECONDS.default };
    const updatedAt = rows.reduce<Date | null>((latest, r) => (!latest || r.updatedAt > latest ? r.updatedAt : latest), null);
    this.cache = { settings: { images, ai }, updatedAt };
    return this.cache;
  }
}

function assertInRange(key: keyof ImageSettings, value: unknown): void {
  const def = IMAGE_SETTING_DEFINITIONS[key];
  if (typeof value !== 'number' || !Number.isInteger(value) || value < def.min || value > def.max) {
    throw new BadRequestException(`${def.label} debe ser un número entero entre ${def.min} y ${def.max}.`);
  }
}

function stripUndefined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}
