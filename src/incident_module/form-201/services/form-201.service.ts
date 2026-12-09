import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Optional,
  Inject,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { randomUUID } from 'crypto';
import { Readable } from 'stream';

import { CreateForm201Dto } from '../dto/create-form-201.dto';
import { UpdateForm201Dto } from '../dto/update-form-201.dto';
import { Form201Entity } from '../entities/form-201.entity';
import { EmergencyService } from '../../../organization_module/emergency/services/emergency.service';
import { UserService } from '../../../user/services/user.service';
import { AttendEntity } from '../../../organization_module/attends/entities/attends.entity';
import { ActionEntity } from '../../action/entities/action.entity';
import { ROLES } from '../../../common/constants';
import { RealtimeService } from '../../../notification/services/realtime.service';
import { IStorageService, StoredObject } from '../../../common/interfaces/storage.interface';
import { normalizeSituationMap } from '../situation-map';
import { normalizeAffectedAreasMap } from '../affected-areas-map';
import { croquisKey, emergencyImageKey } from '../../../common/services/storage/storage-keys';
import { EmergencyAccessService, SCI_CHARGE } from '../../../organization_module/emergency/services/emergency-access.service';
import { EmergencyImageEntity } from '../../../organization_module/emergency-image/entities/emergency-image.entity';
import { CommandPeriod, commandPeriodFor } from '../command-period';
import { ImageProcessingService, imageInputFrom, processedFileName } from '../../../common/services/images/image-processing.service';
import { SystemSettingsService } from '../../../common/system-settings/system-settings.service';

@Injectable()
export class Form201Service {
  private readonly logger = new Logger('Form201Service');

  constructor(
    @InjectRepository(Form201Entity)
    private readonly form201Repository: Repository<Form201Entity>,
    @InjectRepository(AttendEntity)
    private readonly attendRepository: Repository<AttendEntity>,
    @InjectRepository(ActionEntity)
    private readonly actionRepository: Repository<ActionEntity>,
    private readonly emergencyService: EmergencyService,
    private readonly userService: UserService,
    @Inject('STORAGE_SERVICE')
    private readonly storageService: IStorageService,
    private readonly imageProcessing: ImageProcessingService,
    private readonly emergencyAccess: EmergencyAccessService,
    @Optional() private readonly realtimeService?: RealtimeService,
    @Optional() private readonly systemSettings?: SystemSettingsService,
  ) {}

  public async assertCanManageForm201(
    emergencyId: string,
    userId: string,
    userRole: string,
  ): Promise<void> {
    const roleLower = userRole?.toLowerCase();
    if (
      roleLower === ROLES.MANAGER ||
      roleLower === ROLES.ADMIN ||
      roleLower === ROLES.SUADMIN
    ) {
      return;
    }

    const activeCI = await this.attendRepository.findOne({
      where: {
        emergency: { id: emergencyId },
        user: { id: userId },
        chargeSystemName: 'incident_commander',
        isActive: true,
        isDeleted: false,
      },
    });

    if (!activeCI) {
      this.logger.warn(
        `[assertCanManageForm201] Acceso denegado: userId=${userId}, role=${userRole} no es CI activo ni Manager+ en emergencia=${emergencyId}`,
      );
      throw new ForbiddenException(
        'Solo el Comandante del Incidente activo o un usuario con rol Manager o superior puede gestionar el Formulario 201.',
      );
    }
  }

  public async assertCanDeleteForm201(
    emergencyId: string,
    userId: string,
    userRole: string,
  ): Promise<void> {
    const roleLower = userRole?.toLowerCase();
    if (roleLower === ROLES.ADMIN || roleLower === ROLES.SUADMIN) {
      return;
    }

    const activeCI = await this.attendRepository.findOne({
      where: {
        emergency: { id: emergencyId },
        user: { id: userId },
        chargeSystemName: 'incident_commander',
        isActive: true,
        isDeleted: false,
      },
    });

    if (!activeCI) {
      this.logger.warn(
        `[assertCanDeleteForm201] Acceso denegado a eliminar F201: userId=${userId}, role=${userRole} no es Admin ni CI activo en emergencia=${emergencyId}`,
      );
      throw new ForbiddenException(
        'La eliminación de un Formulario 201 está restringida a Administradores o al Comandante de Incidente activo de la emergencia.',
      );
    }
  }

  async create(
    emergencyId: string,
    createForm201Dto: CreateForm201Dto,
    userId: string,
    userRole?: string,
  ): Promise<Form201Entity> {
    this.logger.log(
      `[create] Iniciando creación de Form201. emergencyId=${emergencyId}, userId=${userId}, clientGeneratedId=${createForm201Dto.clientGeneratedId ?? 'N/A'}`,
    );
    try {
      if (userRole) {
        await this.assertCanManageForm201(emergencyId, userId, userRole);
      }
      if (createForm201Dto.clientGeneratedId) {
        const existing = await this.form201Repository.findOne({
          where: { clientGeneratedId: createForm201Dto.clientGeneratedId },
          relations: ['emergency', 'user'],
        });
        if (existing) {
          this.logger.warn(
            `[create] Idempotencia: Form201 con clientGeneratedId ${createForm201Dto.clientGeneratedId} ya procesado. id=${existing.id}`,
          );
          return existing;
        }
      }

      const emergencyEntity = await this.emergencyService.findOne(emergencyId);
      this.emergencyService.assertEditable(emergencyEntity);

      // Solo un F201 abierto a la vez; los finalizados de mandos anteriores no bloquean.
      const activeForm = await this.form201Repository.findOne({
        where: { emergency: { id: emergencyId }, isDeleted: false, isFinalized: false },
      });
      if (activeForm) {
        this.logger.warn(`[create] Ya existe un Form201 activo para la emergencia ${emergencyId}`);
        throw new BadRequestException(
          'Ya existe un Formulario 201 activo para esta emergencia.',
        );
      }

      const userEntity = await this.userService.findOne(userId);

      // Generar código correlativo incremental seguro
      const totalFormsCount = await this.form201Repository.count({
        where: { emergency: { id: emergencyId } },
      });
      const code = `F201-${String(totalFormsCount + 1).padStart(3, '0')}`;

      // Capturar organigrama (snapshot inmutable de attends)
      const attends = await this.attendRepository.find({
        where: { emergency: { id: emergencyId }, isActive: true, isDeleted: false },
        relations: ['user', 'charge'],
      });

      const organizationChart = attends.map((att) => ({
        attendId: att.id,
        user: {
          id: att.user.id,
          name: att.user.name,
          lastName: att.user.lastName,
        },
        charge: {
          id: att.charge.id,
          name: att.charge.name,
          level: att.charge.level,
          systemName: att.chargeSystemName,
        },
        date: att.date,
        hour: att.hour,
      }));

      const form201 = this.form201Repository.create({
        ...createForm201Dto,
        // Se puede iniciar el 201 vacío y completarlo durante el periodo; se exige al finalizar la emergencia.
        date: (createForm201Dto.date ?? new Date().toISOString().slice(0, 10)) as any,
        situationMap: normalizeSituationMap(createForm201Dto.situationMap ?? null),
        affectedAreasMap: normalizeAffectedAreasMap(createForm201Dto.affectedAreasMap ?? null),
        preparedAt: createForm201Dto.preparedAt ? new Date(createForm201Dto.preparedAt) : new Date(),
        code,
        organizationChart: createForm201Dto.organizationChart || { members: organizationChart },
        emergency: emergencyEntity,
        user: userEntity,
      });

      try {
        const saved = await this.form201Repository.save(form201);
        this.logger.log(
          `[create] Form201 creado exitosamente. id=${saved.id}, code=${saved.code}, emergencyId=${emergencyId}`,
        );
        return saved;
      } catch (error) {
        if (error?.code === '23505') {
          this.logger.warn(`[create] Conflicto de código o exclusividad: ${error.message}`);
          throw new ConflictException(
            'Ya existe un Formulario 201 activo para esta emergencia.',
          );
        }
        throw error;
      }
    } catch (error) {
      this.logger.error(`[create] Error al crear Form201. emergencyId=${emergencyId}. Error: ${error.message}`, error.stack);
      throw error;
    }
  }

  async findOne(id: string): Promise<Form201Entity> {
    this.logger.log(`[findOne] Buscando Form201. id=${id}`);
    try {
      const form201 = await this.form201Repository.findOne({
        where: { id, isDeleted: false },
        relations: ['emergency', 'user'],
      });
      if (!form201) {
        this.logger.warn(`[findOne] Form201 no encontrado. id=${id}`);
        throw new NotFoundException('Formulario 201 no encontrado.');
      }
      this.logger.log(`[findOne] Form201 encontrado. id=${form201.id}, code=${form201.code}`);
      return form201;
    } catch (error) {
      this.logger.error(`[findOne] Error al buscar Form201: ${error.message}`, error.stack);
      throw error;
    }
  }

  async findActiveByEmergency(emergencyId: string): Promise<Form201Entity> {
    this.logger.log(`[findActiveByEmergency] Buscando Form201 activo. emergencyId=${emergencyId}`);
    try {
      // El abierto si existe; si no, el más reciente (el último mando ya cerrado).
      const form201 = await this.form201Repository.findOne({
        where: { emergency: { id: emergencyId }, isDeleted: false },
        relations: ['emergency', 'user'],
        order: { isFinalized: 'ASC', createdAt: 'DESC' },
      });
      if (!form201) {
        this.logger.warn(`[findActiveByEmergency] No se encontró Form201 activo. emergencyId=${emergencyId}`);
        throw new NotFoundException(
          'No se encontró un Formulario 201 activo para esta emergencia.',
        );
      }
      this.logger.log(`[findActiveByEmergency] Form201 activo encontrado. id=${form201.id}, code=${form201.code}`);
      return form201;
    } catch (error) {
      this.logger.error(`[findActiveByEmergency] Error al buscar Form201 por emergencia: ${error.message}`, error.stack);
      throw error;
    }
  }

  async findByEmergency(emergencyId: string): Promise<Form201Entity[]> {
    this.logger.log(`[findByEmergency] Listando Form201s por emergencia. emergencyId=${emergencyId}`);
    try {
      const items = await this.form201Repository.find({
        where: { emergency: { id: emergencyId }, isDeleted: false },
        relations: ['emergency', 'user'],
      });
      this.logger.log(`[findByEmergency] Se encontraron ${items.length} formularios. emergencyId=${emergencyId}`);
      return items;
    } catch (error) {
      this.logger.error(`[findByEmergency] Error al listar Form201 por emergencia: ${error.message}`, error.stack);
      throw error;
    }
  }

  async update(
    id: string,
    updateForm201Dto: UpdateForm201Dto,
    userId?: string,
    userRole?: string,
  ): Promise<Form201Entity> {
    this.logger.log(`[update] Actualizando Form201. id=${id}`);
    try {
      const form201 = await this.findOne(id);
      this.emergencyService.assertEditable(form201.emergency);

      if (userId && userRole) {
        await this.assertCanManageForm201(
          form201.emergency.id,
          userId,
          userRole,
        );
      }

      if (form201.isFinalized) {
        this.logger.warn(`[update] Intento de actualizar Form201 ya finalizado. id=${id}`);
        throw new BadRequestException(
          'El formulario ya está finalizado y no se puede editar.',
        );
      }

      const { clientGeneratedId, code, isFinalized, croquisImage, finalizedAt, ...updateData } = updateForm201Dto as any;
      if (updateData.preparedAt) updateData.preparedAt = new Date(updateData.preparedAt);
      if ('situationMap' in updateData) updateData.situationMap = normalizeSituationMap(updateData.situationMap);
      if ('affectedAreasMap' in updateData) updateData.affectedAreasMap = normalizeAffectedAreasMap(updateData.affectedAreasMap);
      await this.form201Repository.update(id, updateData);
      this.logger.log(`[update] Form201 actualizado exitosamente. id=${id}`);
      this.realtimeService?.notifyEmergency(form201.emergency.id, 'form201', 'update', id);

      return await this.findOne(id);
    } catch (error) {
      this.logger.error(`[update] Error al actualizar Form201: ${error.message}`, error.stack);
      throw error;
    }
  }

  /** Mismas reglas que editar: emergencia editable, CI o manager+ y formulario abierto. */
  private async loadEditable(id: string, userId: string, userRole: string): Promise<Form201Entity> {
    const form201 = await this.findOne(id);
    this.emergencyService.assertEditable(form201.emergency);
    await this.assertCanManageForm201(form201.emergency.id, userId, userRole);
    if (form201.isFinalized) {
      throw new BadRequestException('El formulario ya está finalizado y no se puede editar.');
    }
    return form201;
  }

  /** Casilla 12: sube o reemplaza la imagen del croquis. */
  async setCroquis(id: string, file: Express.Multer.File, userId: string, userRole: string): Promise<Form201Entity> {
    if (!file) throw new BadRequestException('Adjunta la imagen del croquis en el campo "file".');
    // Permisos antes de procesar: no gastar CPU en una subida que se va a rechazar.
    const form201 = await this.loadEditable(id, userId, userRole);
    const processed = await this.imageProcessing.process(imageInputFrom(file), 'croquis', {
      timezone: form201.emergency?.timezone,
      maxLongSidePx: (await this.systemSettings?.getImageSettings())?.maxLongSidePx,
    });
    const filename = processedFileName('croquis', processed.image);
    await this.storageService.put(croquisKey(filename), processed.image.buffer);
    await this.form201Repository.update(id, { croquisImage: filename });
    if (form201.croquisImage) await this.storageService.delete(croquisKey(form201.croquisImage));
    this.logger.log(`[setCroquis] Croquis actualizado. id=${id}`);
    this.realtimeService?.notifyEmergency(form201.emergency.id, 'form201', 'update', id);
    return this.findOne(id);
  }

  /**
   * Casilla 12 desde la galería (T8.7): **copia** la foto ya procesada como croquis, así queda
   * aunque la foto no sea oficial y se borre después. Mismos permisos que subir el croquis.
   */
  async setCroquisFromImage(id: string, imageId: string, userId: string, userRole: string): Promise<Form201Entity> {
    const form201 = await this.loadEditable(id, userId, userRole);
    const image = await this.form201Repository.manager.findOne(EmergencyImageEntity, {
      where: { id: imageId, deletedAt: IsNull() },
    });
    if (!image) throw new NotFoundException('La foto no existe o ya se borró.');
    if (image.emergencyId !== form201.emergency.id) {
      throw new BadRequestException('La foto es de otra emergencia.');
    }
    const source = await this.storageService.get(emergencyImageKey(image.emergencyId, image.fileName));
    const filename = `croquis_${randomUUID()}.webp`;
    await this.storageService.put(croquisKey(filename), await readAll(source.stream));
    await this.form201Repository.update(id, { croquisImage: filename });
    if (form201.croquisImage) await this.storageService.delete(croquisKey(form201.croquisImage));
    this.logger.log(`[setCroquisFromImage] Croquis copiado de la imagen ${imageId}. id=${id}`);
    this.realtimeService?.notifyEmergency(form201.emergency.id, 'form201', 'update', id);
    return this.findOne(id);
  }

  /**
   * Anexo de la hoja del 201 (T8.7): las imágenes oficiales subidas durante el periodo de mando
   * de ese 201. El cálculo del periodo vive solo aquí (`commandPeriodFor`).
   */
  async findOfficialImages(id: string, userId: string, userRole: string): Promise<{ period: CommandPeriod; items: OfficialImageView[] }> {
    const form201 = await this.findOne(id);
    const emergencyId = form201.emergency.id;
    await this.emergencyAccess.assertParticipantOrManager(emergencyId, userId, userRole);
    const commanders = await this.attendRepository.find({
      where: { emergency: { id: emergencyId }, isDeleted: false, chargeSystemName: SCI_CHARGE.INCIDENT_COMMANDER },
      relations: ['user'],
    });
    const period = commandPeriodFor(
      { authorId: form201.user?.id ?? null, createdAt: form201.createdAt },
      commanders.map((a) => ({ userId: a.user?.id, start: a.occurredAt ?? a.createdAt, releasedAt: a.releasedAt ?? null })),
      form201.emergency.createdAt,
    );
    const query = this.form201Repository.manager
      .createQueryBuilder(EmergencyImageEntity, 'image')
      .leftJoinAndSelect('image.uploadedBy', 'uploadedBy')
      .where('image.emergency_id = :emergencyId', { emergencyId })
      .andWhere('image.is_official = true')
      .andWhere('image.deleted_at IS NULL')
      .andWhere('image.uploaded_at >= :from', { from: period.from })
      .orderBy('image.uploaded_at', 'ASC');
    if (period.to) query.andWhere('image.uploaded_at < :to', { to: period.to });
    const images = await query.getMany();
    return {
      period,
      items: images.map((image) => ({
        id: image.id,
        caption: image.caption ?? null,
        width: image.width,
        height: image.height,
        takenAt: image.takenAt ?? null,
        uploadedAt: image.uploadedAt,
        uploadedBy: image.uploadedBy ? { id: image.uploadedBy.id, name: image.uploadedBy.name, lastName: image.uploadedBy.lastName } : null,
      })),
    };
  }

  async removeCroquis(id: string, userId: string, userRole: string): Promise<Form201Entity> {
    const form201 = await this.loadEditable(id, userId, userRole);
    if (form201.croquisImage) {
      await this.form201Repository.update(id, { croquisImage: null });
      await this.storageService.delete(croquisKey(form201.croquisImage));
      this.realtimeService?.notifyEmergency(form201.emergency.id, 'form201', 'update', id);
    }
    return this.findOne(id);
  }

  /** Imagen del croquis (404 si el formulario no tiene). */
  async getCroquis(id: string): Promise<{ object: StoredObject; fileName: string }> {
    const form201 = await this.findOne(id);
    if (!form201.croquisImage) throw new NotFoundException('Este Formulario 201 no tiene croquis.');
    return { object: await this.storageService.get(croquisKey(form201.croquisImage)), fileName: form201.croquisImage };
  }

  async finalize(
    id: string,
    userId: string,
    userRole?: string,
  ): Promise<Form201Entity> {
    this.logger.log(`[finalize] Finalizando Form201. id=${id}, userId=${userId}`);
    try {
      const form201 = await this.findOne(id);
      this.emergencyService.assertEditable(form201.emergency);

      if (userRole) {
        await this.assertCanManageForm201(
          form201.emergency.id,
          userId,
          userRole,
        );
      }

      if (form201.isFinalized) {
        this.logger.warn(`[finalize] Form201 ya estaba finalizado. id=${id}`);
        throw new BadRequestException('El formulario ya está finalizado.');
      }

      form201.isFinalized = true;
      form201.finalizedAt = new Date();
      await this.form201Repository.save(form201);

      // Registrar en bitácora de la emergencia
      const now = new Date();
      const user = await this.userService.findOne(userId);
      await this.actionRepository.save(
        this.actionRepository.create({
          description: `Formulario 201 finalizado (${form201.code})`,
          source: 'system',
          date: now,
          hour: `${String(now.getHours()).padStart(2, '0')}:${String(
            now.getMinutes(),
          ).padStart(2, '0')}`,
          user,
          emergency: form201.emergency,
        }),
      );

      this.logger.log(`[finalize] Form201 finalizado exitosamente. id=${id}, code=${form201.code}`);
      return form201;
    } catch (error) {
      this.logger.error(`[finalize] Error al finalizar Form201: ${error.message}`, error.stack);
      throw error;
    }
  }

  async delete(
    id: string,
    userId?: string,
    userRole?: string,
  ): Promise<void> {
    this.logger.log(`[delete] Eliminando Form201. id=${id}`);
    try {
      const form201 = await this.findOne(id);
      this.emergencyService.assertEditable(form201.emergency);

      if (userId && userRole) {
        await this.assertCanDeleteForm201(
          form201.emergency.id,
          userId,
          userRole,
        );
      }

      await this.form201Repository.update(id, { isDeleted: true });
      this.logger.log(`[delete] Form201 eliminado exitosamente. id=${id}`);
      this.realtimeService?.notifyEmergency(form201.emergency.id, 'form201', 'delete', id);
    } catch (error) {
      this.logger.error(`[delete] Error al eliminar Form201: ${error.message}`, error.stack);
      throw error;
    }
  }
}

/** Imagen oficial para el anexo de la hoja del 201. */
export interface OfficialImageView {
  readonly id: string;
  readonly caption: string | null;
  readonly width: number;
  readonly height: number;
  readonly takenAt: Date | null;
  readonly uploadedAt: Date;
  readonly uploadedBy: { id: string; name: string; lastName: string } | null;
}

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}
