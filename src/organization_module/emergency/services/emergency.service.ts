import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, Repository } from 'typeorm';

import {
  CreateEmergencyDto,
  UpdateEmergencyDto,
  ChangeEmergencyStateDto,
  AssignCommanderDto,
  TransferCommandDto,
  MarkArrivalDto,
} from '../dto/';
import { EmergencyEntity } from '../entities/emergency.entity';
import { EmergencyStatus } from '../enums/emergency-status.enum';
import { ActionEntity } from '../../../incident_module/action/entities/action.entity';
import { AttendEntity } from '../../attends/entities/attends.entity';
import { ChargeEntity } from '../../../sci_module/charges/entities/charges.entity';
import { Form201Entity } from '../../../incident_module/form-201/entities/form-201.entity';
import { Form207Entity } from '../../../victim_registry_module/form-207/entities/form-207.entity';
import { TRANSFER_BRIEFING_ITEMS, TRANSFER_BRIEFING_KEYS, missingBriefingItems } from '../transfer-briefing';
import { handlerError } from '../../../common/utils/handlerError.utils';
import { QueryDto } from '../../../common/dto/query.dto';
import {
  ApiResponse,
  PaginatedResult,
} from '../../../common/interfaces/responseMessage.interface';
import {
  EMERGENCY_ALLOWED_ATTRS,
  validateAllowedAttrs,
} from '../../../common/decorators/allowed-query-attrs.decorator';
import { UserService } from '../../../user/services/user.service';
import { ROLES } from '../../../common/constants';
import { EmergencyStateMachine } from './emergency-state-machine';
import { RealtimeService } from '../../../notification/services/realtime.service';
import { NotificationService } from '../../../notification/services/notification.service';
import { SystemSettingsService } from '../../../common/system-settings/system-settings.service';
import { EmergencyAccessService } from './emergency-access.service';
import { getAppTimezone, utcDateHourToInstant } from '../../../config/timezone';
import { setDbActor } from '../../../common/utils/db-actor.util';
import { EmergencyStateChangeEntity } from '../entities/emergency-state-change.entity';
import { EmergencyTypeService } from '../../emergency-type/services/emergency-type.service';
import { cleanName, normalizeName } from '../../../common/utils/normalize-name.util';

/** Campos de la zona administrativa con autocompletado (T1.3). */
export const ZONE_SUGGEST_FIELDS = ['municipality', 'district'] as const;
export type ZoneSuggestField = (typeof ZONE_SUGGEST_FIELDS)[number];

/** Tolerancia de reloj para horas informadas por el cliente (arribo, alta por el lote). */
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

/** Antigüedad máxima de una emergencia registrada sin conexión (T4.3). */
const OFFLINE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** «14:22» en la zona horaria de la emergencia, para la bitácora. */
function localTime(at: Date, timezone?: string): string {
  try {
    return new Intl.DateTimeFormat('es-BO', { timeZone: timezone || getAppTimezone(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
  } catch {
    return at.toISOString().slice(11, 16);
  }
}

/** Municipio y distrito: espacios simples; vacío → `null` (así se borra al editar). */
function cleanZone<T extends { municipality?: string | null; district?: string | null }>(dto: T): T {
  const out = { ...dto };
  for (const field of ZONE_SUGGEST_FIELDS) {
    if (out[field] !== undefined) out[field] = cleanName(out[field]) || null;
  }
  return out;
}

/** Formularios abiertos de una emergencia, por código (sin datos de pacientes). */
import { CloseBlocker, CloseWarning, UNCLASSIFIED_TYPE, describeCloseBlockers, findCloseBlockers, findImageWarnings } from '../close-requirements';
import { EmergencyImageEntity } from '../../emergency-image/entities/emergency-image.entity';

export interface PendingForms {
  form201: { id: string; code: string }[];
  form207: { id: string; code: string }[];
}

/** Lo que el modal de traspaso necesita saber: formularios abiertos y lo que impide traspasar. */
export interface TransferReadiness extends PendingForms {
  blockers: string[];
}

export { UNCLASSIFIED_TYPE };

@Injectable()
export class EmergencyService {
  private readonly logger = new Logger('EmergencyService');

  constructor(
    @InjectRepository(EmergencyEntity)
    private readonly emergencyRepository: Repository<EmergencyEntity>,
    @InjectRepository(ActionEntity)
    private readonly actionRepository: Repository<ActionEntity>,
    private readonly userService: UserService,
    private readonly dataSource: DataSource,
    private readonly stateMachine: EmergencyStateMachine,
    private readonly emergencyAccessService: EmergencyAccessService,
    private readonly emergencyTypeService: EmergencyTypeService,
    @Optional() private readonly realtimeService?: RealtimeService,
    @Optional() private readonly notificationService?: NotificationService,
    @Optional() private readonly systemSettings?: SystemSettingsService,
  ) {}

  public async findAll(
    queryDto: QueryDto,
  ): Promise<PaginatedResult<EmergencyEntity>> {
    this.logger.log(
      `[findAll] Consultando emergencias. limit=${queryDto.limit ?? 'N/A'}, offset=${queryDto.offset ?? 'N/A'}, attr=${queryDto.attr ?? 'N/A'}`,
    );
    try {
      const { limit, offset, order = 'DESC', attr, value } = queryDto;
      validateAllowedAttrs(attr, EMERGENCY_ALLOWED_ATTRS);
      const query = this.emergencyRepository.createQueryBuilder('emergency');
      query.leftJoinAndSelect('emergency.user', 'user');
      // Solo asignaciones vigentes (no borradas), con su usuario: el listado muestra el CI y el
      // conteo de personal. Sin el usuario, el front no puede armar el nombre del comandante.
      query.leftJoinAndSelect('emergency.attends', 'attend', 'attend.is_deleted = false');
      query.leftJoinAndSelect('attend.charge', 'charge');
      query.leftJoinAndSelect('attend.user', 'attendUser');
      query.leftJoinAndSelect('emergency.form201', 'form201');
      query.andWhere('emergency.is_deleted = false');
      if (limit) query.take(limit);
      if (offset) query.skip(offset);
      // Por el instante de inicio (date + hour en UTC); `date` es texto y ordenaba mal entre días iguales.
      query.orderBy('emergency.occurredAt', order.toLocaleUpperCase() as any, 'NULLS LAST');
      query.addOrderBy('emergency.date', order.toLocaleUpperCase() as any);
      if (attr && value)
        query.andWhere(`emergency.${attr} ILIKE :value`, { value: `%${value}%` });
      const [items, total] = await query.getManyAndCount();
      await this.attachVictimCounts(items);
      this.logger.log(`[findAll] Emergencias encontradas. total=${total}, entregadas=${items.length}`);
      return { items, total };
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  /**
   * `victimsCount`: víctimas distintas registradas en los F207 vigentes de cada emergencia (KPI del
   * dashboard, B3). Es un conteo agregado, sin datos de pacientes: no exige acceso al 207.
   */
  private async attachVictimCounts(items: EmergencyEntity[]): Promise<void> {
    if (!items.length) return;
    const rows: { emergency_id: string; victims: string }[] = await this.emergencyRepository.query(
      `SELECT f.emergency_id, COUNT(DISTINCT r.victim_id) AS victims
         FROM registration r
         JOIN form207 f ON f.id = r.form207_id AND f.is_deleted = false
         JOIN victim v ON v.id = r.victim_id AND v.is_deleted = false
        WHERE f.emergency_id = ANY($1)
        GROUP BY f.emergency_id`,
      [items.map((e) => e.id)],
    );
    const counts = new Map(rows.map((r) => [r.emergency_id, Number(r.victims)]));
    for (const item of items) item.victimsCount = counts.get(item.id) ?? 0;
  }

  public async create(
    createEmergencyDto: CreateEmergencyDto,
    userId: string,
    options?: { id?: string; clientGeneratedId?: string; syncedAt?: Date },
  ): Promise<EmergencyEntity> {
    this.logger.log(
      `[create] Iniciando creación de emergencia. userId=${userId}, name=${createEmergencyDto.name}, clientGeneratedId=${options?.clientGeneratedId}`,
    );
    try {
      if (options?.clientGeneratedId) {
        const existing = await this.emergencyRepository.findOne({
          where: { clientGeneratedId: options.clientGeneratedId },
        });
        if (existing) {
          this.logger.log(`[create] Emergencia ya existente por clientGeneratedId=${options.clientGeneratedId}`);
          return existing;
        }
      }

      if (options?.id) {
        const existingById = await this.emergencyRepository.findOne({
          where: { id: options.id },
        });
        if (existingById) {
          if (options.clientGeneratedId && existingById.clientGeneratedId === options.clientGeneratedId) {
            return existingById;
          }
          throw new BadRequestException('ID_CONFLICT: El identificador ya pertenece a otra emergencia.');
        }
      }

      const createEmergency = cleanZone(createEmergencyDto);
      const userEntity = await this.userService.findOne(userId);

      // Por el lote, la hora es la del teléfono al registrar: sin ella, la emergencia quedaría con
      // la de la sincronización, que puede ser horas después (T4.3).
      if (options?.syncedAt) {
        const occurredAt = utcDateHourToInstant(createEmergency.date, createEmergency.hour);
        const nowMs = Date.now();
        if (
          !occurredAt ||
          occurredAt.getTime() > nowMs + FUTURE_TOLERANCE_MS ||
          occurredAt.getTime() < nowMs - OFFLINE_MAX_AGE_MS
        ) {
          throw new BadRequestException(
            'INVALID_OCCURRED_AT: La fecha y hora de la emergencia son obligatorias, no pueden estar en el futuro ni tener más de 7 días.',
          );
        }
      }

      const queryRunner = this.dataSource.createQueryRunner();
      await queryRunner.connect();
      await queryRunner.startTransaction();
      try {
        // Secuencia y no MAX+1: dos altas simultáneas leían el mismo máximo y chocaban contra el
        // índice único del código (migración EmergencyCodeSequence).
        const result = await queryRunner.query(`SELECT nextval('emergency_code_seq') AS next_val`);
        const nextCode = `EMG-${String(result[0].next_val).padStart(3, '0')}`;
        // Autor del alta en el historial de estados (fila NULL → p del trigger).
        await setDbActor(queryRunner.manager, userEntity.id);
        // En terreno los segundos cuentan: nada es obligatorio al registrar. Lo que falte se completa
        // después y se exige al finalizar (ver findCloseBlockers).
        const now = new Date();
        // El tipo se resuelve en el catálogo (o se agrega): se guarda su id y su nombre canónico.
        const emergencyType = await this.emergencyTypeService.findOrCreate(createEmergency.type, queryRunner.manager);
        const type = emergencyType.name;
        const emergencyCreate: EmergencyEntity = queryRunner.manager.create(
          EmergencyEntity,
          {
            ...(options?.id ? { id: options.id } : {}),
            ...(options?.clientGeneratedId ? { clientGeneratedId: options.clientGeneratedId } : {}),
            ...(options?.syncedAt ? { syncedAt: options.syncedAt } : {}),
            ...createEmergency,
            type,
            typeId: emergencyType.id,
            name: createEmergency.name?.trim() || `${type === UNCLASSIFIED_TYPE ? 'Emergencia' : type} ${nextCode}`,
            date: createEmergency.date ?? (now.toISOString().slice(0, 10) as unknown as Date),
            hour: createEmergency.hour?.trim() || now.toISOString().slice(11, 16),
            code: nextCode,
            state: EmergencyStatus.Pending,
            // La zona no la decide el cliente: es la de la institución al momento del registro.
            timezone: getAppTimezone(),
            user: { id: userEntity.id },
          },
        );
        const emergencyCreated = await queryRunner.manager.save(
          emergencyCreate,
        );

        // Auto-asignación del creador como Comandante de Incidente inicial (Punto 3)
        try {
          const commanderCharge = await queryRunner.manager.findOne(
            ChargeEntity,
            { where: { systemName: 'incident_commander', isDeleted: false } },
          );
          if (commanderCharge) {
            const now = new Date();
            const hourStr = `${String(now.getHours()).padStart(2, '0')}:${String(
              now.getMinutes(),
            ).padStart(2, '0')}`;

            const initialCommanderAttend = queryRunner.manager.create(
              AttendEntity,
              {
                date: now,
                hour: hourStr,
                isActive: true,
                chargeSystemName: 'incident_commander',
                user: { id: userEntity.id },
                emergency: { id: emergencyCreated.id },
                charge: { id: commanderCharge.id },
              },
            );
            await queryRunner.manager.save(initialCommanderAttend);

            // Registro en bitácora
            const creatorName =
              `${userEntity.name || ''} ${userEntity.lastName || ''}`.trim() ||
              userEntity.email;
            const actionRecord = queryRunner.manager.create(ActionEntity, {
              description: `Emergencia creada. Comandante de Incidente inicial asignado: ${creatorName}`,
              source: 'system',
              date: now,
              hour: hourStr,
              user: { id: userEntity.id },
              emergency: { id: emergencyCreated.id },
            });
            await queryRunner.manager.save(actionRecord);

            this.logger.log(
              `[create] Comandante de Incidente inicial auto-asignado: user=${userEntity.id}, emergency=${emergencyCreated.id}`,
            );
          } else {
            this.logger.warn(
              `[create] Cargo 'incident_commander' no encontrado en catálogo. No se pudo auto-asignar CI inicial.`,
            );
          }
        } catch (ciError: any) {
          this.logger.warn(
            `[create] Advertencia al auto-asignar CI inicial: ${ciError.message}`,
          );
        }

        await queryRunner.commitTransaction();
        this.logger.log(
          `[create] Emergencia creada exitosamente. id=${emergencyCreated.id}, code=${nextCode}`,
        );
        return await this.findOne(emergencyCreated.id);
      } catch (error) {
        await queryRunner.rollbackTransaction();
        throw error;
      } finally {
        await queryRunner.release();
      }
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  public async findOne(id: string): Promise<EmergencyEntity> {
    this.logger.log(`[findOne] Buscando emergencia con relaciones completas. id=${id}`);
    try {
      const emergency: EmergencyEntity = await this.emergencyRepository.findOne({
        where: { id, isDeleted: false },
        relations: [
          'user',
          'attends',
          'attends.user',
          'attends.charge',
          'initialAssessment',
          'form201',
        ],
      });

      if (emergency) {
        if (emergency.attends) {
          emergency.attends = emergency.attends.filter(
            (attend) => !attend.isDeleted,
          );
        }
        if (emergency.form201) {
          emergency.form201 = emergency.form201.filter(
            (form) => !form.isDeleted,
          );
        }
      }

      if (!emergency) {
        this.logger.warn(`[findOne] Emergencia no encontrada. id=${id}`);
        throw new NotFoundException('Emergencia no encontrada.');
      }
      // Límites de imágenes vigentes (propios o del sistema): la web muestra los contadores sin
      // consultar los parámetros, que solo lee el suadmin (T8.3).
      if (this.systemSettings) emergency.imageLimits = await this.systemSettings.limitsFor(emergency);
      this.logger.log(
        `[findOne] Emergencia encontrada. id=${emergency.id}, code=${emergency.code}, state=${emergency.state}`,
      );
      return emergency;
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  public async update(
    id: string,
    updateEmergencyDto: UpdateEmergencyDto,
    userId?: string,
    userRole?: string,
  ): Promise<EmergencyEntity> {
    this.logger.log(`[update] Actualizando emergencia. id=${id}`);
    try {
      const emergency: EmergencyEntity = await this.findOne(id);
      this.assertEditable(emergency);
      if (userRole) {
        await this.emergencyAccessService.assertCommanderOrManager(
          emergency.id,
          userId,
          userRole,
          'Solo el Comandante del Incidente o un usuario con rol Manager o superior puede editar la emergencia.',
        );
      }
      // La zona horaria queda fija desde la creación: no se acepta del cliente.
      const { timezone: _ignoredTimezone, ...updateEmergency } = updateEmergencyDto as UpdateEmergencyDto & { timezone?: string };
      const changes: Partial<EmergencyEntity> = cleanZone(updateEmergency);
      if (updateEmergency.type !== undefined) {
        const emergencyType = await this.emergencyTypeService.findOrCreate(updateEmergency.type);
        changes.type = emergencyType.name;
        changes.typeId = emergencyType.id;
      }
      const emergencyUpdated = await this.emergencyRepository.update(
        emergency.id,
        changes,
      );
      if (emergencyUpdated.affected === 0) {
        this.logger.warn(`[update] No se modificó ningún registro. id=${id}`);
        throw new NotFoundException('Emergencia no actualizada.');
      }
      this.logger.log(`[update] Emergencia actualizada exitosamente. id=${id}`);
      this.realtimeService?.notifyEmergency(emergency.id, 'emergency', 'update', emergency.id);
      return await this.findOne(id);
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  public assertEditable(emergency: EmergencyEntity): void {
    if (emergency.state === EmergencyStatus.Finished) {
      this.logger.warn(`[assertEditable] Operación rechazada: emergencia finalizada. id=${emergency.id}`);
      throw new BadRequestException(
        'La emergencia está finalizada. No se permiten ediciones. Solicite reapertura a un administrador.',
      );
    }
    if (emergency.state === EmergencyStatus.Canceled) {
      this.logger.warn(`[assertEditable] Operación rechazada: emergencia cancelada. id=${emergency.id}`);
      throw new BadRequestException(
        'La emergencia está cancelada. No se permiten ediciones.',
      );
    }
  }

  public async changeState(
    id: string,
    changeStateDto: ChangeEmergencyStateDto,
    userId: string,
    userRole: string,
  ): Promise<EmergencyEntity> {
    this.logger.log(
      `[changeState] Transición de estado solicitada. id=${id}, targetState=${changeStateDto.state}, userId=${userId}, userRole=${userRole}`,
    );
    try {
      const emergency = await this.emergencyRepository.findOne({
        where: { id, isDeleted: false },
        relations: ['form201', 'form207', 'initialAssessment'],
      });
      if (!emergency) {
        this.logger.warn(`[changeState] Emergencia no encontrada. id=${id}`);
        throw new NotFoundException('Emergencia no encontrada.');
      }

      await this.emergencyAccessService.assertCommanderOrManager(
        emergency.id,
        userId,
        userRole,
        'Solo el Comandante del Incidente o un usuario con rol Manager o superior puede cambiar el estado de la emergencia.',
      );

      const from = emergency.state;
      const to = changeStateDto.state;
      this.stateMachine.assertTransition(from, to);

      if (
        (from === EmergencyStatus.Pending || from === EmergencyStatus.Active) &&
        to === EmergencyStatus.Canceled
      ) {
        if (!changeStateDto.cancellationReason) {
          this.logger.warn(`[changeState] Cancelación rechazada por falta de motivo. id=${id}`);
          throw new BadRequestException(
            'El motivo de cancelación es obligatorio.',
          );
        }
      }

      if (from === EmergencyStatus.Active && to === EmergencyStatus.Finished) {
        const pendingForms = this.getPendingForms(emergency);
        if (pendingForms.length) {
          this.logger.warn(
            `[changeState] Finalización rechazada. Formularios pendientes: ${pendingForms.join(', ')}. id=${id}`,
          );
          throw new BadRequestException(
            `No se puede finalizar la emergencia. Formularios pendientes de finalizar: ${pendingForms.join(
              ', ',
            )}`,
          );
        }
        // Lo que se dejó en blanco durante la emergencia se exige al cerrarla.
        const closeBlockers = findCloseBlockers(emergency);
        if (closeBlockers.length) {
          this.logger.warn(`[changeState] Finalización rechazada por datos faltantes. id=${id}`);
          throw new BadRequestException(describeCloseBlockers(closeBlockers));
        }
      }

      if (from === EmergencyStatus.Finished && to === EmergencyStatus.Active) {
        if (userRole !== ROLES.MANAGER && userRole !== ROLES.ADMIN && userRole !== ROLES.SUADMIN) {
          this.logger.warn(`[changeState] Reapertura rechazada por rol insuficiente. userId=${userId}, role=${userRole}`);
          throw new ForbiddenException(
            'Solo un usuario MANAGER puede reabrir una emergencia finalizada.',
          );
        }
      }

      const actionDescription = this.buildTransitionActionDescription(
        from,
        to,
        changeStateDto,
      );
      const reason = to === EmergencyStatus.Canceled ? changeStateDto.cancellationReason?.trim() : null;

      // Estado, historial (lo escribe el trigger con el actor y el motivo de la transacción) y
      // bitácora van juntos: si algo falla, no queda un cambio de estado sin su registro.
      const queryRunner = this.dataSource.createQueryRunner();
      await queryRunner.connect();
      await queryRunner.startTransaction();
      try {
        await setDbActor(queryRunner.manager, userId, reason);
        await queryRunner.manager.update(EmergencyEntity, emergency.id, {
          state: to,
          // Imágenes (T8.4): al cerrar empieza el plazo para borrar las no oficiales; al reabrir se
          // anula (vuelve a empezar cuando se cierre de nuevo).
          imagesPurgeAt: await this.imagesPurgeAtFor(to),
        });
        if (actionDescription) {
          const now = new Date();
          await queryRunner.manager.save(
            queryRunner.manager.create(ActionEntity, {
              description: actionDescription,
              source: 'system',
              date: now,
              hour: `${String(now.getHours()).padStart(2, '0')}:${String(
                now.getMinutes(),
              ).padStart(2, '0')}`,
              user: { id: userId },
              emergency: { id: emergency.id },
            }),
          );
        }
        await queryRunner.commitTransaction();
      } catch (error) {
        await queryRunner.rollbackTransaction();
        throw error;
      } finally {
        await queryRunner.release();
      }
      emergency.state = to;

      this.logger.log(`[changeState] Estado de emergencia cambiado con éxito: ${from} -> ${to}. id=${id}`);
      const label = ({ p: 'Pendiente', a: 'Activa', f: 'Finalizada', c: 'Cancelada' } as Record<string, string>)[to] ?? to;
      this.notificationService?.notifyUsers(
        (emergency.attends ?? []).filter((a) => a.isActive && !a.isDeleted).map((a) => a.user?.id),
        {
          type: 'emergency_state_change',
          title: `${emergency.code}: ${label}`,
          message: `La emergencia "${emergency.name}" pasó a ${label}.`,
          emergencyId: emergency.id,
        },
        userId,
      );
      // Quien tenga abierto el Centro de Mando ve el nuevo estado (y la fecha de borrado de fotos).
      this.realtimeService?.notifyEmergency(emergency.id, 'emergency', 'update', emergency.id);
      return this.findOne(id);
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  /** Plazo de las imágenes no oficiales según el estado al que pasa la emergencia (T8.4). */
  private async imagesPurgeAtFor(state: EmergencyStatus): Promise<Date | null> {
    if (state !== EmergencyStatus.Finished && state !== EmergencyStatus.Canceled) return null;
    const days = (await this.systemSettings?.getImageSettings())?.purgeAfterDays ?? 15;
    return new Date(Date.now() + days * 86_400_000);
  }

  /**
   * Autocompletado de municipio o distrito a partir de lo ya registrado: hasta 10 valores, sin
   * distinguir tildes ni mayúsculas, los más usados primero. De cada grupo se sugiere la escritura
   * más frecuente. No hay tabla propia: si más adelante hace falta fusionar, se pasa a catálogo.
   */
  public async suggestZone(field: ZoneSuggestField, search = '', department?: string): Promise<string[]> {
    if (!ZONE_SUGGEST_FIELDS.includes(field)) {
      throw new BadRequestException(`field: debe ser ${ZONE_SUGGEST_FIELDS.join(' o ')}.`);
    }
    const params: unknown[] = [];
    let byDepartment = '';
    if (department) {
      params.push(department);
      byDepartment = `AND department = $1`;
    }
    const rows: { value: string; uses: string }[] = await this.emergencyRepository.query(
      `SELECT ${field} AS value, COUNT(*) AS uses
         FROM emergency
        WHERE is_deleted = false AND ${field} IS NOT NULL ${byDepartment}
        GROUP BY ${field}`,
      params,
    );
    const term = normalizeName(search);
    const groups = new Map<string, { total: number; best: string; bestUses: number }>();
    for (const row of rows) {
      const key = normalizeName(row.value);
      if (!key || (term && !key.includes(term))) continue;
      const uses = Number(row.uses);
      const group = groups.get(key) ?? { total: 0, best: row.value, bestUses: 0 };
      group.total += uses;
      if (uses > group.bestUses) {
        group.best = cleanName(row.value);
        group.bestUses = uses;
      }
      groups.set(key, group);
    }
    return [...groups.values()]
      .sort((a, b) => b.total - a.total || a.best.localeCompare(b.best))
      .slice(0, 10)
      .map((g) => g.best);
  }

  /**
   * Hora de primer arribo a la escena (T1.4, decisión 39): la marcan y corrigen solo el CI activo y
   * manager+, con la emergencia abierta. Sin `arrivedAt` toma la hora del servidor; con un valor la
   * corrige; con `null` la borra. Recibe `userId` y `userRole` para servir también al lote móvil.
   */
  public async markArrival(
    id: string,
    dto: MarkArrivalDto,
    userId: string,
    userRole: string,
  ): Promise<EmergencyEntity> {
    this.logger.log(`[markArrival] id=${id}, userId=${userId}, arrivedAt=${dto.arrivedAt === undefined ? 'servidor' : dto.arrivedAt}`);
    try {
      const emergency = await this.findOne(id);
      this.assertEditable(emergency);
      await this.emergencyAccessService.assertCommanderOrManager(
        emergency.id,
        userId,
        userRole,
        'Solo el Comandante del Incidente o un usuario con rol Manager o superior puede marcar el arribo.',
      );

      const previous = emergency.firstArrivalAt ? new Date(emergency.firstArrivalAt) : null;
      const arrivedAt = dto.arrivedAt === null ? null : dto.arrivedAt ? new Date(dto.arrivedAt) : new Date();
      if (arrivedAt) {
        const startedAt = emergency.occurredAt ? new Date(emergency.occurredAt) : null;
        if (startedAt && arrivedAt.getTime() < startedAt.getTime()) {
          throw new BadRequestException(
            `La hora de arribo no puede ser anterior al inicio de la emergencia (${localTime(startedAt, emergency.timezone)}).`,
          );
        }
        if (arrivedAt.getTime() > Date.now() + FUTURE_TOLERANCE_MS) {
          throw new BadRequestException('La hora de arribo no puede estar en el futuro.');
        }
      } else if (!previous) {
        throw new BadRequestException('La emergencia no tiene un arribo marcado.');
      }

      const tz = emergency.timezone;
      const description = !arrivedAt
        ? `Arribo borrado (estaba marcado a las ${localTime(previous, tz)})`
        : previous
          ? `Arribo corregido: ${localTime(previous, tz)} → ${localTime(arrivedAt, tz)}`
          : `Arribo a la escena: ${localTime(arrivedAt, tz)}`;

      await this.dataSource.transaction(async (manager) => {
        await manager.update(EmergencyEntity, emergency.id, { firstArrivalAt: arrivedAt });
        const now = new Date();
        await manager.save(
          manager.create(ActionEntity, {
            description,
            source: 'system',
            date: now,
            hour: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
            user: { id: userId },
            emergency: { id: emergency.id },
          }),
        );
      });
      this.logger.log(`[markArrival] ${description}. id=${id}`);
      this.realtimeService?.notifyEmergency(emergency.id, 'emergency', 'update', emergency.id);
      return await this.findOne(id);
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  /** Cambios de estado de la emergencia, del alta en adelante (los escribe un trigger). */
  public async getStateHistory(id: string): Promise<EmergencyStateChangeEntity[]> {
    const exists = await this.emergencyRepository.findOne({ where: { id, isDeleted: false }, select: ['id'] });
    if (!exists) throw new NotFoundException('Emergencia no encontrada.');
    return this.emergencyRepository.manager.find(EmergencyStateChangeEntity, {
      where: { emergency: { id } },
      order: { occurredAt: 'ASC', createdAt: 'ASC' },
    });
  }

  public async delete(id: string): Promise<ApiResponse<null>> {
    this.logger.log(`[delete] Eliminando emergencia. id=${id}`);
    try {
      const emergency = await this.findOne(id);
      const deletedEmergency = await this.emergencyRepository.update(
        emergency.id,
        { isDeleted: true },
      );
      if (deletedEmergency.affected === 0)
        throw new BadRequestException('Emergencia no eliminada.');
      this.logger.log(`[delete] Emergencia eliminada exitosamente. id=${id}`);
      this.realtimeService?.notifyEmergency(emergency.id, 'emergency', 'delete', emergency.id);
      return {
        success: true,
        statusCode: 200,
        message: 'Emergencia eliminada.',
        data: null,
      };
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  public async assignCommander(
    emergencyId: string,
    assignCommanderDto: AssignCommanderDto,
    requesterId: string,
    requesterRole: string,
  ): Promise<EmergencyEntity> {
    this.logger.log(
      `[assignCommander] Asignando CI inicial para emergencia ${emergencyId}. nuevoCI=${assignCommanderDto.commanderUserId}, requester=${requesterId}`,
    );
    try {
      const emergency = await this.findOne(emergencyId);
      this.assertEditable(emergency);

      const roleLower = requesterRole?.toLowerCase();
      const isManagerOrAbove =
        roleLower === ROLES.MANAGER ||
        roleLower === ROLES.ADMIN ||
        roleLower === ROLES.SUADMIN;
      const isCreator = emergency.user?.id === requesterId;

      if (!isManagerOrAbove && !isCreator) {
        throw new ForbiddenException(
          'Solo un usuario con rol Manager o superior, o el creador de la emergencia, puede asignar al Comandante de Incidente inicial.',
        );
      }

      const targetUserId =
        assignCommanderDto.commanderUserId || assignCommanderDto.userId;
      if (!targetUserId) {
        throw new BadRequestException('El ID del comandante es obligatorio.');
      }

      const newCommanderUser = await this.userService.findOne(targetUserId);
      if (!newCommanderUser || !newCommanderUser.isActive) {
        throw new BadRequestException(
          'El usuario a asignar como Comandante de Incidente no existe o se encuentra inactivo.',
        );
      }

      const queryRunner = this.dataSource.createQueryRunner();
      await queryRunner.connect();
      await queryRunner.startTransaction();

      try {
        const commanderCharge = await queryRunner.manager.findOne(
          ChargeEntity,
          { where: { systemName: 'incident_commander', isDeleted: false } },
        );
        if (!commanderCharge) {
          throw new NotFoundException(
            'Cargo de Comandante del Incidente no encontrado en el catálogo.',
          );
        }

        // Buscar si ya hay un CI activo
        const currentActiveCI = await queryRunner.manager.findOne(AttendEntity, {
          where: {
            emergency: { id: emergencyId },
            chargeSystemName: 'incident_commander',
            isActive: true,
            isDeleted: false,
          },
          relations: ['user'],
        });

        if (currentActiveCI?.user?.id === newCommanderUser.id) {
          throw new ConflictException(
            'El usuario indicado ya es el Comandante del Incidente activo.',
          );
        }

        // Al ser asignación inicial (no traspaso formal), se libera la asignación previa provisional
        if (currentActiveCI) {
          currentActiveCI.isActive = false;
          currentActiveCI.isDeleted = true;
          await queryRunner.manager.save(currentActiveCI);
        }

        const now = new Date();
        const hourStr = `${String(now.getHours()).padStart(2, '0')}:${String(
          now.getMinutes(),
        ).padStart(2, '0')}`;

        // Asignar el nuevo CI
        const newCIAttend = queryRunner.manager.create(AttendEntity, {
          date: now,
          hour: hourStr,
          isActive: true,
          chargeSystemName: 'incident_commander',
          charge: { id: commanderCharge.id },
          user: { id: newCommanderUser.id },
          emergency: { id: emergency.id },
        });
        await queryRunner.manager.save(newCIAttend);

        const newName =
          `${newCommanderUser.name || ''} ${newCommanderUser.lastName || ''}`.trim() ||
          newCommanderUser.email;
        const actionRecord = queryRunner.manager.create(ActionEntity, {
          description: `Comandante de Incidente inicial asignado: ${newName}`,
          source: 'system',
          date: now,
          hour: hourStr,
          user: { id: requesterId },
          emergency: { id: emergency.id },
        });
        await queryRunner.manager.save(actionRecord);

        await queryRunner.commitTransaction();
        this.logger.log(
          `[assignCommander] CI asignado exitosamente: user=${newCommanderUser.id} en emergencia=${emergencyId}`,
        );
        this.notificationService?.notifyUsers([newCommanderUser.id], {
          type: 'ci_change',
          title: `Eres el Comandante del Incidente (${emergency.code})`,
          message: `Te asignaron el mando de la emergencia "${emergency.name}".`,
          emergencyId: emergency.id,
        }, requesterId);
        return await this.findOne(emergencyId);
      } catch (error) {
        await queryRunner.rollbackTransaction();
        throw error;
      } finally {
        await queryRunner.release();
      }
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  public async transferCommand(
    emergencyId: string,
    transferCommandDto: TransferCommandDto,
    requesterId: string,
    requesterRole: string,
  ): Promise<EmergencyEntity> {
    this.logger.log(
      `[transferCommand] Iniciando traspaso formal de mando en emergencia ${emergencyId}. nuevoCI=${transferCommandDto.newCommanderUserId}, requester=${requesterId}`,
    );
    try {
      const emergency = await this.findOne(emergencyId);
      this.assertEditable(emergency);

      // 0. Casillas mínimas del SCI-201 completas antes de transferir (manual, reglas del 201).
      const blockers = await this.findTransferBlockers(emergency);
      if (blockers.length) {
        this.logger.warn(`[transferCommand] Traspaso rechazado: ${blockers.join(' | ')}`);
        throw new BadRequestException(`No se puede traspasar el mando todavía: ${blockers.join(' ')}`);
      }

      // 0b. Lista de transferencia del manual (paso 8): todos los temas confirmados.
      const missing = missingBriefingItems(transferCommandDto.briefing);
      if (missing.length) {
        throw new BadRequestException(
          `Confirma todos los temas de la lista de transferencia: ${missing.map((k) => TRANSFER_BRIEFING_ITEMS[k]).join('; ')}.`,
        );
      }

      // 1. El traspaso cierra el periodo del CI saliente: F201 y F207 deben estar finalizados
      //    (decisión 6). POST /emergency/:id/forms/finalize-all los cierra en un paso.
      const pending = await this.findPendingForms(emergencyId);
      if (pending.form201.length || pending.form207.length) {
        const codes = [...pending.form201, ...pending.form207].map((f) => f.code);
        this.logger.warn(
          `[transferCommand] Traspaso rechazado: formularios sin finalizar ${codes.join(', ')}.`,
        );
        throw new BadRequestException(
          `Finaliza los formularios abiertos antes de traspasar el mando: ${codes.join(', ')}.`,
        );
      }

      // 2. Verificar permisos del solicitante: Rol >= MANAGER O CI activo actual
      const roleLower = requesterRole?.toLowerCase();
      const isManagerOrAbove =
        roleLower === ROLES.MANAGER ||
        roleLower === ROLES.ADMIN ||
        roleLower === ROLES.SUADMIN;

      const currentActiveCI = await this.emergencyRepository.manager.findOne(
        AttendEntity,
        {
          where: {
            emergency: { id: emergencyId },
            chargeSystemName: 'incident_commander',
            isActive: true,
            isDeleted: false,
          },
          relations: ['user'],
        },
      );

      const isCurrentCI = currentActiveCI?.user?.id === requesterId;
      if (!isManagerOrAbove && !isCurrentCI) {
        throw new ForbiddenException(
          'Solo el Comandante del Incidente activo o un usuario con rol Manager o superior puede traspasar el mando.',
        );
      }

      // 3. Validar nuevo CI
      const targetUserId =
        transferCommandDto.newCommanderUserId ||
        transferCommandDto.commanderUserId ||
        transferCommandDto.userId;
      if (!targetUserId) {
        throw new BadRequestException(
          'El ID del nuevo comandante es obligatorio.',
        );
      }

      const newCommanderUser = await this.userService.findOne(targetUserId);
      if (!newCommanderUser || !newCommanderUser.isActive) {
        throw new BadRequestException(
          'El usuario a asumir como nuevo Comandante de Incidente no existe o está inactivo.',
        );
      }

      if (currentActiveCI?.user?.id === newCommanderUser.id) {
        throw new ConflictException(
          'El usuario indicado ya es el Comandante del Incidente activo.',
        );
      }

      const queryRunner = this.dataSource.createQueryRunner();
      await queryRunner.connect();
      await queryRunner.startTransaction();

      try {
        const commanderCharge = await queryRunner.manager.findOne(
          ChargeEntity,
          { where: { systemName: 'incident_commander', isDeleted: false } },
        );
        if (!commanderCharge) {
          throw new NotFoundException(
            'Cargo de Comandante del Incidente no encontrado en el catálogo.',
          );
        }

        // 4. Sellar periodo del CI anterior: isActive = false (mantiene historial del periodo).
        //    `releasedAt` es la hora de salida que usa la casilla 14 (T1.7).
        const handoverAt = new Date();
        if (currentActiveCI) {
          currentActiveCI.isActive = false;
          currentActiveCI.releasedAt = handoverAt;
          await queryRunner.manager.save(currentActiveCI);
        }

        // Si el nuevo CI tenía otro attend activo en la emergencia, cerrarlo para asumir mando
        const existingAttendNewCI = await queryRunner.manager.findOne(
          AttendEntity,
          {
            where: {
              emergency: { id: emergencyId },
              user: { id: newCommanderUser.id },
              isActive: true,
              isDeleted: false,
            },
          },
        );
        if (existingAttendNewCI) {
          existingAttendNewCI.isActive = false;
          existingAttendNewCI.releasedAt = handoverAt;
          await queryRunner.manager.save(existingAttendNewCI);
        }

        // 5. Iniciar nuevo periodo de mando para el nuevo CI
        const now = new Date();
        const hourStr = `${String(now.getHours()).padStart(2, '0')}:${String(
          now.getMinutes(),
        ).padStart(2, '0')}`;

        const newPeriodCIAttend = queryRunner.manager.create(AttendEntity, {
          date: now,
          hour: hourStr,
          isActive: true,
          chargeSystemName: 'incident_commander',
          charge: { id: commanderCharge.id },
          user: { id: newCommanderUser.id },
          emergency: { id: emergency.id },
        });
        await queryRunner.manager.save(newPeriodCIAttend);

        // 6. Registro formal en bitácora
        const prevName = currentActiveCI?.user
          ? `${currentActiveCI.user.name || ''} ${currentActiveCI.user.lastName || ''}`.trim()
          : 'Comandante previo';
        const newName =
          `${newCommanderUser.name || ''} ${newCommanderUser.lastName || ''}`.trim() ||
          newCommanderUser.email;

        const notes = transferCommandDto.notes?.trim();
        const actionRecord = queryRunner.manager.create(ActionEntity, {
          description:
            `Traspaso de mando: de ${prevName} a ${newName}. Entrega en persona con el SCI-201 completo; ` +
            `temas cubiertos: ${TRANSFER_BRIEFING_KEYS.filter((k) => k !== 'in_person').map((k) => TRANSFER_BRIEFING_ITEMS[k]).join('; ')}.` +
            (notes ? ` Observaciones: ${notes}` : ''),
          source: 'system',
          date: now,
          hour: hourStr,
          user: { id: requesterId },
          emergency: { id: emergency.id },
        });
        await queryRunner.manager.save(actionRecord);

        await queryRunner.commitTransaction();
        this.logger.log(
          `[transferCommand] Traspaso de mando completado exitosamente: de ${prevName} a ${newName} en emergencia ${emergencyId}`,
        );
        this.notificationService?.notifyUsers([newCommanderUser.id], {
          type: 'ci_change',
          title: `Asumiste el mando (${emergency.code})`,
          message: `${prevName} te traspasó el mando de "${emergency.name}". Prepara tu Formulario 201.`,
          emergencyId: emergency.id,
        }, requesterId);
        this.notificationService?.notifyUsers([currentActiveCI?.user?.id], {
          type: 'ci_change',
          title: `Entregaste el mando (${emergency.code})`,
          message: `${newName} es ahora el Comandante del Incidente de "${emergency.name}".`,
          emergencyId: emergency.id,
        }, requesterId);
        return await this.findOne(emergencyId);
      } catch (error) {
        await queryRunner.rollbackTransaction();
        throw error;
      } finally {
        await queryRunner.release();
      }
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  /** Códigos de formularios abiertos. Ignora los borrados: no deben bloquear el cierre. */
  private getPendingForms(emergency: EmergencyEntity): string[] {
    return [...(emergency.form201 ?? []), ...(emergency.form207 ?? [])]
      .filter((form) => !form.isFinalized && !form.isDeleted)
      .map((form) => form.code);
  }

  /**
   * Lo que impide traspasar el mando según el manual: "los campos 1, 2, 3, 4, 5, 6, 10 y 11 deben
   * estar completos antes de permitir una transferencia de mando". Las casillas 2, 4, 5 y 10 ya las
   * exige el formulario del 201; aquí se controla que exista el 201 del mando saliente (preparado
   * después de que asumió), el lugar del incidente (3) y la ubicación del PC (6).
   */
  public async findTransferBlockers(emergency: EmergencyEntity): Promise<string[]> {
    const blockers: string[] = [];
    if (!emergency.location_description?.trim() && !emergency.coordinates?.length) {
      blockers.push('Casilla 3: falta el lugar del incidente (descripción o punto en el mapa).');
    }
    if (!emergency.coordinates_pc?.length) {
      blockers.push('Casilla 6: falta la ubicación del Puesto de Comando (PC); agrégala desde "Editar".');
    }
    const commander = await this.emergencyRepository.manager.findOne(AttendEntity, {
      where: { emergency: { id: emergency.id }, chargeSystemName: 'incident_commander', isActive: true, isDeleted: false },
    });
    if (commander) {
      // Instante exacto en que se registró la asignación: `occurred_at` (date + hour) tiene precisión
      // de minutos y un 201 hecho segundos antes del traspaso contaría como del mando nuevo.
      const since = commander.createdAt;
      const ownForm = (emergency.form201 ?? []).some((f) => !f.isDeleted && f.createdAt >= since);
      if (!ownForm) {
        blockers.push('Falta el Formulario 201 del mando actual: el CI debe prepararlo antes de entregar el mando.');
      }
    }
    return blockers;
  }

  /** Qué falta para finalizar la emergencia (formularios abiertos y datos sin completar). */
  public async getCloseReadiness(
    emergencyId: string,
  ): Promise<{ pendingForms: string[]; blockers: CloseBlocker[]; warnings: CloseWarning[] }> {
    const emergency = await this.emergencyRepository.findOne({
      where: { id: emergencyId, isDeleted: false },
      relations: ['form201', 'form207', 'initialAssessment'],
    });
    if (!emergency) throw new NotFoundException('Emergencia no encontrada.');
    return {
      pendingForms: this.getPendingForms(emergency),
      blockers: findCloseBlockers(emergency),
      warnings: await this.findImageWarnings(emergencyId),
    };
  }

  /** Avisos de fotos al cerrar (T8.6): no bloquean, `changeState` no los mira. */
  private async findImageWarnings(emergencyId: string): Promise<CloseWarning[]> {
    const where = { emergency: { id: emergencyId }, deletedAt: IsNull() };
    const [total, official, settings] = await Promise.all([
      this.emergencyRepository.manager.count(EmergencyImageEntity, { where }),
      this.emergencyRepository.manager.count(EmergencyImageEntity, { where: { ...where, isOfficial: true } }),
      this.systemSettings?.getImageSettings(),
    ]);
    return findImageWarnings({ total, official, purgeAfterDays: settings?.purgeAfterDays ?? 15 });
  }

  /** Formularios abiertos y bloqueos, para el modal de traspaso de mando. */
  public async getTransferReadiness(emergencyId: string): Promise<TransferReadiness> {
    const emergency = await this.findOne(emergencyId);
    const [pending, blockers] = await Promise.all([
      this.findPendingForms(emergencyId),
      this.findTransferBlockers(emergency),
    ]);
    return { ...pending, blockers };
  }

  /** Formularios abiertos de la emergencia (para el traspaso de mando y el cierre). */
  public async findPendingForms(emergencyId: string): Promise<PendingForms> {
    const where = { emergency: { id: emergencyId }, isFinalized: false, isDeleted: false };
    const [form201, form207] = await Promise.all([
      this.emergencyRepository.manager.find(Form201Entity, { where, order: { createdAt: 'ASC' } }),
      this.emergencyRepository.manager.find(Form207Entity, { where, order: { createdAt: 'ASC' } }),
    ]);
    const brief = (f: { id: string; code: string }) => ({ id: f.id, code: f.code });
    return { form201: form201.map(brief), form207: form207.map(brief) };
  }

  /**
   * Finaliza en una sola transacción el F201 abierto y todos los F207 abiertos: acceso rápido
   * previo al traspaso de mando (decisión 6). Tras esto nadie puede cargar más datos en ellos.
   * CI activo o manager+.
   */
  public async finalizeAllForms(
    emergencyId: string,
    userId: string,
    userRole: string,
  ): Promise<PendingForms> {
    const emergency = await this.findOne(emergencyId);
    this.assertEditable(emergency);
    await this.emergencyAccessService.assertCommanderOrManager(
      emergencyId,
      userId,
      userRole,
      'Solo el Comandante del Incidente o un usuario con rol Manager o superior puede finalizar los formularios.',
    );

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      const where = { emergency: { id: emergencyId }, isFinalized: false, isDeleted: false };
      // `relations: ['emergency']` para que el aviso en tiempo real sepa a qué sala emitir.
      const forms201 = await queryRunner.manager.find(Form201Entity, { where, relations: ['emergency'] });
      const forms207 = await queryRunner.manager.find(Form207Entity, { where, relations: ['emergency'] });
      for (const form of [...forms201, ...forms207]) form.isFinalized = true;
      const finalizedAt = new Date();
      for (const form of forms201) form.finalizedAt = finalizedAt;
      await queryRunner.manager.save(forms201);
      await queryRunner.manager.save(forms207);

      const codes = [...forms201, ...forms207].map((f) => f.code);
      if (codes.length) {
        const now = new Date();
        await queryRunner.manager.save(
          queryRunner.manager.create(ActionEntity, {
            description: `Formularios finalizados en bloque para el traspaso de mando: ${codes.join(', ')}`,
            source: 'system',
            date: now,
            hour: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
            user: { id: userId },
            emergency: { id: emergencyId },
          }),
        );
      }
      await queryRunner.commitTransaction();
      this.logger.log(`[finalizeAllForms] Finalizados ${codes.length} formularios. emergencyId=${emergencyId}`);
      const brief = (f: { id: string; code: string }) => ({ id: f.id, code: f.code });
      return { form201: forms201.map(brief), form207: forms207.map(brief) };
    } catch (error) {
      await queryRunner.rollbackTransaction();
      handlerError(error, this.logger);
    } finally {
      await queryRunner.release();
    }
  }

  private buildTransitionActionDescription(
    from: EmergencyStatus,
    to: EmergencyStatus,
    changeStateDto: ChangeEmergencyStateDto,
  ): string | null {
    if (from === EmergencyStatus.Pending && to === EmergencyStatus.Active)
      return 'Emergencia activada';
    if (
      (from === EmergencyStatus.Pending || from === EmergencyStatus.Active) &&
      to === EmergencyStatus.Canceled
    )
      return `Emergencia cancelada: ${changeStateDto.cancellationReason}`;
    if (from === EmergencyStatus.Finished && to === EmergencyStatus.Active)
      return 'Emergencia reabierta';
    return null;
  }
}
