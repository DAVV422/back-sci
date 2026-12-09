import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { DataSource, EntityManager, In, IsNull, Repository } from 'typeorm';

import { EmergencyImageEntity } from '../entities/emergency-image.entity';
import { EmergencyEntity } from '../../emergency/entities/emergency.entity';
import { EmergencyStatus } from '../../emergency/enums/emergency-status.enum';
import { EmergencyAccessService } from '../../emergency/services/emergency-access.service';
import { ActionEntity } from '../../../incident_module/action/entities/action.entity';
import { IStorageService, StoredObject } from '../../../common/interfaces/storage.interface';
import { emergencyImageKey } from '../../../common/services/storage/storage-keys';
import { ImageProcessingService, imageInputFrom } from '../../../common/services/images/image-processing.service';
import { EmergencyImageLimits, SystemSettingsService } from '../../../common/system-settings/system-settings.service';
import { RealtimeService } from '../../../notification/services/realtime.service';
import { ROLES } from '../../../common/constants';
import { SetEmergencyImageLimitsDto, UploadEmergencyImageDto } from '../dto/emergency-image.dto';

export interface ImagePerson {
  readonly id: string;
  readonly name: string;
  readonly lastName: string;
}

/** Una imagen tal como la ve la web o el móvil (sin nombres de archivo internos). */
export interface EmergencyImageView {
  readonly id: string;
  readonly emergencyId: string;
  readonly clientGeneratedId: string | null;
  readonly caption: string | null;
  readonly width: number;
  readonly height: number;
  readonly sizeBytes: number;
  readonly originalSizeBytes: number;
  readonly originalFormat: string;
  readonly takenAt: Date | null;
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly uploadedAt: Date;
  readonly uploadedBy: ImagePerson | null;
  readonly isOfficial: boolean;
  readonly officialMarkedAt: Date | null;
  readonly officialMarkedBy: ImagePerson | null;
  /** Quien consulta puede cambiar la descripción (autor o CI). */
  readonly canEdit: boolean;
  /** Quien consulta puede borrarla (autor o CI, con la emergencia abierta). */
  readonly canDelete: boolean;
}

export interface EmergencyImageList {
  readonly items: EmergencyImageView[];
  /** Subidas que cuentan para el límite (no las borró quien las subió). */
  readonly uploadedCount: number;
  readonly officialCount: number;
  readonly limits: EmergencyImageLimits;
  readonly permissions: {
    readonly canUpload: boolean;
    readonly canMarkOfficial: boolean;
    readonly canChangeLimits: boolean;
    /** Ya pasó `images_purge_at`: las no oficiales se borraron y la selección quedó cerrada. */
    readonly selectionClosed: boolean;
  };
}

interface Requester {
  readonly id: string;
  readonly role: string;
}

const OPEN_STATES: readonly string[] = [EmergencyStatus.Pending, EmergencyStatus.Active];
const isOpen = (emergency: Pick<EmergencyEntity, 'state'>) => OPEN_STATES.includes(emergency.state);

/**
 * Imágenes de la emergencia (fase 8, T8.4): el personal asignado sube fotos, el CI elige las
 * oficiales y las demás se borran a los N días de cerrar la emergencia.
 *
 * - **Subir:** asignado activo o manager+, con la emergencia pendiente o activa, hasta el límite.
 * - **Ver:** manager+ y quien participó (asignación activa o pasada). Nunca hay URL pública.
 * - **Descripción y borrado:** quien la subió o el CI (borrar, solo con la emergencia abierta).
 * - **Oficiales:** solo el CI vigente (el último, si está cerrada), hasta `images_purge_at`.
 */
@Injectable()
export class EmergencyImageService {
  private readonly logger = new Logger('EmergencyImageService');

  constructor(
    @InjectRepository(EmergencyImageEntity)
    private readonly imageRepository: Repository<EmergencyImageEntity>,
    @InjectRepository(EmergencyEntity)
    private readonly emergencyRepository: Repository<EmergencyEntity>,
    private readonly dataSource: DataSource,
    private readonly access: EmergencyAccessService,
    private readonly images: ImageProcessingService,
    private readonly settings: SystemSettingsService,
    @Inject('STORAGE_SERVICE') private readonly storage: IStorageService,
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  // ---------------------------------------------------------------- subir

  async upload(
    emergencyId: string,
    file: Express.Multer.File | undefined,
    dto: UploadEmergencyImageDto,
    user: Requester,
  ): Promise<EmergencyImageView> {
    const emergency = await this.findEmergency(emergencyId);
    await this.access.assertMember(
      emergencyId, user.id, user.role,
      'Solo el personal asignado a la emergencia o un usuario con rol Manager o superior puede subir imágenes.',
    );

    // Reintento del móvil: devuelve la imagen ya creada, sin procesar de nuevo.
    if (dto.clientGeneratedId) {
      const existing = await this.findByClientId(dto.clientGeneratedId);
      if (existing && existing.emergencyId !== emergencyId) {
        throw new ConflictException('Ese clientGeneratedId ya se usó para una imagen de otra emergencia.');
      }
      if (existing) return this.view(existing, user, emergency, await this.commanderOf(emergency));
    }

    if (!isOpen(emergency)) {
      throw new BadRequestException('Solo se pueden subir imágenes mientras la emergencia está pendiente o activa.');
    }
    const limits = await this.settings.limitsFor(emergency);
    await this.assertUploadRoom(emergencyId, limits.uploadLimit);
    if (!file) throw new BadRequestException('Adjunta la imagen en el campo "file".');

    const processed = await this.images.process(imageInputFrom(file), 'photo', {
      maxLongSidePx: (await this.settings.getImageSettings()).maxLongSidePx,
      timezone: emergency.timezone,
    });

    const base = `img_${randomUUID()}`;
    const fileName = `${base}${processed.image.extension}`;
    const thumbFileName = `${base}_thumb${processed.thumbnail!.extension}`;
    await this.storage.put(emergencyImageKey(emergencyId, fileName), processed.image.buffer);
    await this.storage.put(emergencyImageKey(emergencyId, thumbFileName), processed.thumbnail!.buffer);

    let saved: EmergencyImageEntity;
    try {
      saved = await this.dataSource.transaction(async manager => {
        // Un candado por emergencia: dos subidas a la vez no pasan juntas el límite.
        await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`emergency_image:${emergencyId}`]);
        if (dto.clientGeneratedId) {
          const raced = await manager.findOne(EmergencyImageEntity, { where: { clientGeneratedId: dto.clientGeneratedId }, relations: ['emergency'] });
          if (raced) return raced;
        }
        await this.assertUploadRoom(emergencyId, limits.uploadLimit, manager);
        return manager.save(
          manager.create(EmergencyImageEntity, {
            emergency: { id: emergencyId } as EmergencyEntity,
            fileName,
            thumbFileName,
            width: processed.image.width,
            height: processed.image.height,
            sizeBytes: processed.image.sizeBytes,
            originalSizeBytes: processed.originalSizeBytes,
            originalFormat: processed.originalFormat,
            caption: dto.caption ?? null,
            takenAt: processed.takenAt ?? null,
            latitude: processed.latitude ?? null,
            longitude: processed.longitude ?? null,
            uploadedBy: { id: user.id } as never,
            uploadedAt: new Date(),
            clientGeneratedId: dto.clientGeneratedId ?? null,
          }),
        );
      });
    } catch (error) {
      await this.deleteFiles(emergencyId, fileName, thumbFileName);
      throw error;
    }
    if (saved.fileName !== fileName) {
      // Otro reintento con el mismo `clientGeneratedId` ganó la carrera: se descartan estos archivos.
      await this.deleteFiles(emergencyId, fileName, thumbFileName);
    } else {
      this.logger.log(`[upload] Imagen ${saved.id} en emergencia=${emergencyId} por userId=${user.id}`);
      this.notify(emergencyId, 'insert', saved.id);
    }
    return this.view(await this.findImage(saved.id), user, emergency, await this.commanderOf(emergency));
  }

  // ---------------------------------------------------------------- ver

  async list(emergencyId: string, user: Requester): Promise<EmergencyImageList> {
    const emergency = await this.findEmergency(emergencyId);
    await this.access.assertParticipantOrManager(emergencyId, user.id, user.role);
    const [items, limits, commanderId, uploadedCount, canUpload] = await Promise.all([
      this.imageRepository.find({
        where: { emergency: { id: emergencyId }, deletedAt: IsNull() },
        relations: ['uploadedBy', 'officialMarkedBy', 'emergency'],
        order: { uploadedAt: 'ASC' },
      }),
      this.settings.limitsFor(emergency),
      this.commanderOf(emergency),
      this.countTowardLimit(emergencyId),
      this.canUpload(emergency, user),
    ]);
    const selectionClosed = this.isSelectionClosed(emergency);
    return {
      items: items.map(image => this.view(image, user, emergency, commanderId)),
      uploadedCount,
      officialCount: items.filter(i => i.isOfficial).length,
      limits,
      permissions: {
        canUpload,
        canMarkOfficial: commanderId === user.id && !selectionClosed,
        canChangeLimits: user.role === ROLES.SUADMIN,
        selectionClosed,
      },
    };
  }

  /** Archivo o miniatura de una imagen, con los mismos permisos que la lista. */
  async getFile(imageId: string, which: 'file' | 'thumb', user: Requester): Promise<StoredObject> {
    const image = await this.findImage(imageId);
    await this.access.assertParticipantOrManager(image.emergencyId, user.id, user.role);
    return this.storage.get(emergencyImageKey(image.emergencyId, which === 'thumb' ? image.thumbFileName : image.fileName));
  }

  // ---------------------------------------------------------------- editar y borrar

  async updateCaption(imageId: string, caption: string | null, user: Requester): Promise<EmergencyImageView> {
    const image = await this.findImage(imageId);
    const emergency = await this.findEmergency(image.emergencyId);
    const commanderId = await this.commanderOf(emergency);
    if (image.uploadedBy?.id !== user.id && commanderId !== user.id) {
      throw new ForbiddenException('Solo quien subió la imagen o el Comandante del Incidente puede cambiar su descripción.');
    }
    await this.imageRepository.update(image.id, { caption: caption ?? null });
    this.notify(image.emergencyId, 'update', image.id);
    return this.view(await this.findImage(image.id), user, emergency, commanderId);
  }

  async remove(imageId: string, user: Requester): Promise<void> {
    const image = await this.findImage(imageId);
    const emergency = await this.findEmergency(image.emergencyId);
    const commanderId = await this.commanderOf(emergency);
    if (image.uploadedBy?.id !== user.id && commanderId !== user.id) {
      throw new ForbiddenException('Solo quien subió la imagen o el Comandante del Incidente puede borrarla.');
    }
    if (!isOpen(emergency)) {
      throw new BadRequestException(
        'Con la emergencia cerrada las imágenes ya no se borran a mano: las no oficiales se borran solas al vencer el plazo.',
      );
    }
    await this.imageRepository.update(image.id, {
      deletedAt: new Date(),
      deletedReason: 'user',
      isDeleted: true,
      isOfficial: false,
    });
    await this.deleteFiles(image.emergencyId, image.fileName, image.thumbFileName);
    this.logger.log(`[remove] Imagen ${image.id} borrada por userId=${user.id}`);
    this.notify(image.emergencyId, 'delete', image.id);
  }

  // ---------------------------------------------------------------- oficiales

  /** Reemplaza la selección de oficiales por `imageIds` (solo el CI). */
  async setOfficial(emergencyId: string, imageIds: string[], user: Requester): Promise<EmergencyImageList> {
    const emergency = await this.findEmergency(emergencyId);
    await this.access.assertCurrentCommander(emergencyId, user.id, isOpen(emergency));
    if (this.isSelectionClosed(emergency)) {
      throw new ConflictException('Las imágenes no oficiales ya se borraron; la selección quedó cerrada.');
    }
    const wanted = [...new Set(imageIds)];
    const limits = await this.settings.limitsFor(emergency);
    if (wanted.length > limits.officialLimit) {
      throw new BadRequestException(`Se pueden marcar hasta ${limits.officialLimit} imágenes oficiales.`);
    }
    const current = await this.imageRepository.find({
      where: { emergency: { id: emergencyId }, deletedAt: IsNull() },
      relations: ['emergency'],
    });
    const known = new Set(current.map(i => i.id));
    if (wanted.some(id => !known.has(id))) {
      throw new BadRequestException('Alguna de las imágenes no existe en esta emergencia o ya se borró.');
    }

    const before = current.filter(i => i.isOfficial).map(i => i.id);
    const toMark = wanted.filter(id => !before.includes(id));
    const toUnmark = before.filter(id => !wanted.includes(id));
    if (toMark.length || toUnmark.length) {
      await this.dataSource.transaction(async manager => {
        const now = new Date();
        if (toUnmark.length) {
          await manager.update(EmergencyImageEntity, { id: In(toUnmark) }, { isOfficial: false, officialMarkedBy: null, officialMarkedAt: null });
        }
        if (toMark.length) {
          await manager.update(EmergencyImageEntity, { id: In(toMark) }, { isOfficial: true, officialMarkedBy: { id: user.id } as never, officialMarkedAt: now });
        }
        await this.log(manager, emergencyId, user.id, `Imágenes oficiales: ${wanted.length} (antes ${before.length})`);
      });
      this.logger.log(`[setOfficial] emergencia=${emergencyId}: ${before.length} → ${wanted.length} oficiales, userId=${user.id}`);
      this.notify(emergencyId, 'update');
    }
    return this.list(emergencyId, user);
  }

  // ---------------------------------------------------------------- límites (suadmin)

  async setLimits(emergencyId: string, dto: SetEmergencyImageLimitsDto, user: Requester): Promise<EmergencyImageList> {
    const emergency = await this.findEmergency(emergencyId);
    const changes: Partial<EmergencyEntity> = {};
    if (dto.uploadLimit !== undefined) changes.imageUploadLimit = dto.uploadLimit;
    if (dto.officialLimit !== undefined) changes.imageOfficialLimit = dto.officialLimit;
    const next = await this.settings.limitsFor({ ...emergency, ...changes });
    if (next.customOfficialLimit && next.officialLimit > next.uploadLimit) {
      throw new BadRequestException('Las imágenes oficiales no pueden superar el máximo de imágenes por emergencia.');
    }
    const officialCount = await this.imageRepository.count({ where: { emergency: { id: emergencyId }, deletedAt: IsNull(), isOfficial: true } });
    if (next.officialLimit < officialCount) {
      throw new BadRequestException(`Ya hay ${officialCount} imágenes oficiales: el límite no puede ser menor.`);
    }
    if (Object.keys(changes).length) {
      await this.emergencyRepository.update(emergencyId, changes);
      await this.dataSource.transaction(manager =>
        this.log(manager, emergencyId, user.id, `Límites de imágenes de esta emergencia: ${next.uploadLimit} subidas, ${next.officialLimit} oficiales`),
      );
      this.notify(emergencyId, 'update');
    }
    return this.list(emergencyId, user);
  }

  // ---------------------------------------------------------------- borrado por plazo

  /**
   * Borra archivo y miniatura de las imágenes **no oficiales** de las emergencias cuyo plazo venció
   * (`images_purge_at <= now`) y las marca `expired`. Idempotente: si un archivo ya no está, sigue.
   */
  async purgeExpired(now = new Date()): Promise<{ emergencies: number; images: number }> {
    const due: Array<{ id: string }> = await this.dataSource.query(
      `SELECT DISTINCT e.id FROM emergency e
         JOIN emergency_image i ON i.emergency_id = e.id
        WHERE e.images_purge_at IS NOT NULL AND e.images_purge_at <= $1
          AND i.deleted_at IS NULL AND i.is_official = false`,
      [now],
    );
    let total = 0;
    const purgeAfterDays = (await this.settings.getImageSettings()).purgeAfterDays;
    for (const { id: emergencyId } of due) {
      try {
        const expired = await this.imageRepository.find({
          where: { emergency: { id: emergencyId }, deletedAt: IsNull(), isOfficial: false },
          relations: ['emergency'],
        });
        if (!expired.length) continue;
        for (const image of expired) await this.deleteFiles(emergencyId, image.fileName, image.thumbFileName);
        const emergency = await this.findEmergency(emergencyId);
        await this.dataSource.transaction(async manager => {
          await manager.update(
            EmergencyImageEntity,
            { id: In(expired.map(i => i.id)) },
            { deletedAt: now, deletedReason: 'expired', isDeleted: true },
          );
          const authorId = (await this.commanderOf(emergency)) ?? emergency.user?.id;
          if (authorId) {
            const plural = expired.length === 1 ? 'imagen no oficial' : 'imágenes no oficiales';
            await this.log(manager, emergencyId, authorId, `Se borraron ${expired.length} ${plural} (plazo de ${purgeAfterDays} días)`);
          }
        });
        total += expired.length;
        this.notify(emergencyId, 'delete');
        this.logger.log(`[purgeExpired] emergencia=${emergencyId}: ${expired.length} imágenes no oficiales borradas`);
      } catch (error) {
        // Una emergencia con problemas no frena a las demás; se reintenta en la próxima pasada.
        this.logger.error(`[purgeExpired] emergencia=${emergencyId}: ${(error as Error).message}`);
      }
    }
    return { emergencies: due.length, images: total };
  }

  // ---------------------------------------------------------------- auxiliares

  private async findEmergency(id: string): Promise<EmergencyEntity> {
    const emergency = await this.emergencyRepository.findOne({ where: { id, isDeleted: false }, relations: ['user'] });
    if (!emergency) throw new NotFoundException('Emergencia no encontrada.');
    return emergency;
  }

  private async findImage(id: string): Promise<EmergencyImageEntity> {
    const image = await this.imageRepository.findOne({
      where: { id, deletedAt: IsNull() },
      relations: ['uploadedBy', 'officialMarkedBy', 'emergency'],
    });
    if (!image) throw new NotFoundException('Imagen no encontrada.');
    return image;
  }

  private findByClientId(clientGeneratedId: string): Promise<EmergencyImageEntity | null> {
    return this.imageRepository.findOne({
      where: { clientGeneratedId },
      relations: ['uploadedBy', 'officialMarkedBy', 'emergency'],
    });
  }

  private commanderOf(emergency: EmergencyEntity): Promise<string | null> {
    return this.access.currentCommanderId(emergency.id, isOpen(emergency));
  }

  private isSelectionClosed(emergency: Pick<EmergencyEntity, 'imagesPurgeAt'>): boolean {
    return !!emergency.imagesPurgeAt && emergency.imagesPurgeAt.getTime() <= Date.now();
  }

  private async canUpload(emergency: EmergencyEntity, user: Requester): Promise<boolean> {
    if (!isOpen(emergency)) return false;
    try {
      await this.access.assertMember(emergency.id, user.id, user.role);
      return true;
    } catch {
      return false;
    }
  }

  /** Cuentan las vigentes y las borradas por el plazo; no las que borró quien las subió. */
  private countTowardLimit(emergencyId: string, manager?: EntityManager): Promise<number> {
    const repo = manager ? manager.getRepository(EmergencyImageEntity) : this.imageRepository;
    return repo
      .createQueryBuilder('i')
      .where('i.emergency_id = :emergencyId', { emergencyId })
      .andWhere(`(i.deleted_reason IS NULL OR i.deleted_reason <> 'user')`)
      .getCount();
  }

  private async assertUploadRoom(emergencyId: string, uploadLimit: number, manager?: EntityManager): Promise<void> {
    if ((await this.countTowardLimit(emergencyId, manager)) >= uploadLimit) {
      throw new BadRequestException(`Se alcanzó el máximo de ${uploadLimit} imágenes para esta emergencia.`);
    }
  }

  private async deleteFiles(emergencyId: string, ...fileNames: string[]): Promise<void> {
    for (const name of fileNames) {
      await this.storage.delete(emergencyImageKey(emergencyId, name)).catch(error => {
        this.logger.warn(`[deleteFiles] ${name}: ${(error as Error).message}`);
      });
    }
  }

  private async log(manager: EntityManager, emergencyId: string, userId: string, description: string): Promise<void> {
    const now = new Date();
    await manager.save(
      manager.create(ActionEntity, {
        description,
        source: 'system',
        date: now,
        hour: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
        user: { id: userId },
        emergency: { id: emergencyId },
      }),
    );
  }

  private notify(emergencyId: string, operation: 'insert' | 'update' | 'delete', imageId?: string): void {
    this.realtime?.notifyEmergency(emergencyId, 'emergency_image', operation, imageId);
  }

  private view(image: EmergencyImageEntity, user: Requester, emergency: EmergencyEntity, commanderId: string | null): EmergencyImageView {
    const person = (u?: { id: string; name: string; lastName: string } | null): ImagePerson | null =>
      u ? { id: u.id, name: u.name, lastName: u.lastName } : null;
    const isAuthorOrCommander = image.uploadedBy?.id === user.id || commanderId === user.id;
    return {
      id: image.id,
      emergencyId: image.emergencyId ?? emergency.id,
      clientGeneratedId: image.clientGeneratedId ?? null,
      caption: image.caption ?? null,
      width: image.width,
      height: image.height,
      sizeBytes: image.sizeBytes,
      originalSizeBytes: image.originalSizeBytes,
      originalFormat: image.originalFormat,
      takenAt: image.takenAt ?? null,
      latitude: image.latitude ?? null,
      longitude: image.longitude ?? null,
      uploadedAt: image.uploadedAt,
      uploadedBy: person(image.uploadedBy),
      isOfficial: image.isOfficial,
      officialMarkedAt: image.officialMarkedAt ?? null,
      officialMarkedBy: person(image.officialMarkedBy),
      canEdit: isAuthorOrCommander,
      canDelete: isAuthorOrCommander && isOpen(emergency),
    };
  }
}
