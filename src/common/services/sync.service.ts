import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  forwardRef,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ClassConstructor } from 'class-transformer';
import { In, Repository } from 'typeorm';

import {
  SyncBatchDto,
  SyncErrorCode,
  SyncOperationDto,
  SyncOperationResult,
} from '../dto/sync-batch.dto';
import { validateDto } from '../validation/validation-options';
import { EmergencyService } from '../../organization_module/emergency/services/emergency.service';
import { InitialAssessmentService } from '../../organization_module/emergency/services/initial-assessment.service';
import { AttendService } from '../../organization_module/attends/services/attends.service';
import { Form201Service } from '../../incident_module/form-201/services/form-201.service';
import { Form207Service } from '../../victim_registry_module/form-207/services/form-207.service';
import { VictimService } from '../../victim_registry_module/victim/services/victim.service';
import { RegistrationService } from '../../victim_registry_module/registration/services/registration.service';
import { ActionService } from '../../incident_module/action/services/action.service';
import { NotificationService } from '../../notification/services/notification.service';
import { EmergencyAccessService } from '../../organization_module/emergency/services/emergency-access.service';
import { UserService } from '../../user/services/user.service';
import { InstitutionService } from '../../institution/services/institution.service';

import { EmergencyStatus } from '../../organization_module/emergency/enums/emergency-status.enum';
import { CreateEmergencyDto } from '../../organization_module/emergency/dto/create-emergency.dto';
import { MarkArrivalDto } from '../../organization_module/emergency/dto/mark-arrival.dto';
import { CreateInitialAssessmentDto } from '../../organization_module/emergency/dto/create-initial-assessment.dto';
import { UpdateInitialAssessmentDto } from '../../organization_module/emergency/dto/update-initial-assessment.dto';
import { CreateAttendDto } from '../../organization_module/attends/dto/create-attend.dto';
import { UpdateAttendDto } from '../../organization_module/attends/dto/update-attend.dto';
import { ReleaseAttendDto } from '../../organization_module/attends/dto/release-attend.dto';
import { CreateForm201Dto } from '../../incident_module/form-201/dto/create-form-201.dto';
import { UpdateForm201Dto } from '../../incident_module/form-201/dto/update-form-201.dto';
import { CreateForm207Dto } from '../../victim_registry_module/form-207/dto/create-form-207.dto';
import { CreateVictimDto } from '../../victim_registry_module/victim/dto/create-victim.dto';
import { UpdateVictimDto } from '../../victim_registry_module/victim/dto/update-victim.dto';
import { CreateRegistrationDto } from '../../victim_registry_module/registration/dto/create-registration.dto';
import { CreateActionDto } from '../../incident_module/action/dto/create-action.dto';

import { EmergencyEntity } from '../../organization_module/emergency/entities/emergency.entity';
import { InitialAssessmentEntity } from '../../organization_module/emergency/entities/initial-assessment.entity';
import { AttendEntity } from '../../organization_module/attends/entities/attends.entity';
import { ChargeEntity } from '../../sci_module/charges/entities/charges.entity';
import { EmergencyTypeEntity } from '../../organization_module/emergency-type/entities/emergency-type.entity';
import { HealthFacilityEntity } from '../../victim_registry_module/health-facility/entities/health-facility.entity';
import { EquipmentEntity } from '../../organization_module/equipment/entities/equipment.entity';
import { VehicleEntity } from '../../organization_module/vehicle/entities/vehicle.entity';
import { ResourceEntity } from '../../organization_module/resource/entities/resource.entity';
import { ActionEntity } from '../../incident_module/action/entities/action.entity';
import { Form207Entity } from '../../victim_registry_module/form-207/entities/form-207.entity';
import { RegistrationEntity } from '../../victim_registry_module/registration/entities/registration.entity';
import { getAppTimezone, utcDateHour, utcDateHourToInstant } from '../../config/timezone';

/** Lo que una operación necesita, ya validado, para llamar a su servicio. */
interface PreparedOperation {
  dto: any;
  id?: string;
  emergencyId?: string;
  form207Id?: string;
  baseUpdatedAt?: string | Date;
}

interface SyncOperationSpec {
  dto: ClassConstructor<object>;
  needsId?: boolean;
  idempotent?: boolean;
  run: (
    op: PreparedOperation,
    userId: string,
    userRole: string,
    rawOp: SyncOperationDto,
  ) => Promise<{ id?: string; warning?: 'CONCURRENT_EDIT'; overwrittenFields?: string[]; details?: string[]; data?: any } | null>;
}

const BATCH_FIELDS = ['id', 'form207Id', 'emergencyId'] as const;

@Injectable()
export class SyncService {
  private readonly logger = new Logger('SyncService');

  private readonly operations: Record<string, SyncOperationSpec> = {
    // -------------------------------------------------------------
    // Emergencia (T4.3)
    // -------------------------------------------------------------
    'emergency:create': {
      dto: CreateEmergencyDto,
      idempotent: true,
      run: async (op, userId, _role, rawOp) => {
        const emg = await this.emergencyService.create(op.dto, userId, {
          id: rawOp.clientGeneratedId,
          clientGeneratedId: rawOp.clientGeneratedId,
          syncedAt: new Date(),
        });
        return {
          id: emg.id,
          data: {
            id: emg.id,
            code: emg.code,
            name: emg.name,
            state: emg.state,
          },
        };
      },
    },

    // -------------------------------------------------------------
    // Primer Arribo (T4.5)
    // -------------------------------------------------------------
    'emergency:arrival': {
      dto: MarkArrivalDto,
      run: async (op, userId, userRole, rawOp) => {
        if (!op.dto.arrivedAt) {
          throw new BadRequestException('arrivedAt es obligatorio en la sincronización offline.');
        }
        const emergencyId = op.emergencyId || rawOp.emergencyId;
        const emergency = await this.emergencyService.findOne(emergencyId);

        // Permiso primero: solo CI o manager+ (T4.5)
        await this.emergencyAccessService.assertCommanderOrManager(
          emergency.id,
          userId,
          userRole,
          'Solo el Comandante del Incidente o un usuario con rol Manager o superior puede marcar el arribo.',
        );

        // Si ya hay arribo registrado, gana el más temprano (T4.5)
        if (emergency.firstArrivalAt) {
          const currentArrivalMs = new Date(emergency.firstArrivalAt).getTime();
          const incomingArrivalMs = new Date(op.dto.arrivedAt).getTime();
          // El mismo arribo (un reintento) no es una edición concurrente.
          if (incomingArrivalMs === currentArrivalMs) return { id: emergency.id };
          if (incomingArrivalMs > currentArrivalMs) {
            return {
              id: emergency.id,
              warning: 'CONCURRENT_EDIT',
              details: ['Se conservó el primer arribo más temprano ya registrado.'],
            };
          }
        }

        const updated = await this.emergencyService.markArrival(
          emergencyId,
          op.dto,
          userId,
          userRole,
        );
        return { id: updated.id };
      },
    },

    // -------------------------------------------------------------
    // Evaluación Inicial (T4.4)
    // -------------------------------------------------------------
    'initialAssessment:create': {
      dto: CreateInitialAssessmentDto,
      idempotent: true,
      run: async (op, userId, userRole, rawOp) => {
        const emergencyId = op.emergencyId || rawOp.emergencyId;
        const emergency = await this.emergencyRepository.findOne({
          where: { id: emergencyId },
          relations: ['initialAssessment'],
        });

        // Reintento del mismo alta: ya está guardada, no es una edición concurrente.
        if (emergency?.initialAssessment?.clientGeneratedId === rawOp.clientGeneratedId) {
          return { id: emergency.initialAssessment.id };
        }

        // Si ya existe (ej. la central la creó mientras el móvil no tenía señal),
        // se convierte en update con aviso CONCURRENT_EDIT (T4.4)
        if (emergency?.initialAssessment) {
          await this.initialAssessmentService.update(
            emergencyId,
            op.dto,
            userId,
            userRole,
          );
          return {
            id: emergency.initialAssessment.id,
            warning: 'CONCURRENT_EDIT',
            details: ['La evaluación inicial ya existía; se actualizaron los campos enviados.'],
          };
        }

        const created = await this.initialAssessmentService.create(
          emergencyId,
          op.dto,
          userId,
          userRole,
          {
            id: rawOp.clientGeneratedId,
            clientGeneratedId: rawOp.clientGeneratedId,
          },
        );
        return { id: created.id };
      },
    },

    'initialAssessment:update': {
      dto: UpdateInitialAssessmentDto,
      run: async (op, userId, userRole, rawOp) => {
        const emergencyId = op.emergencyId || rawOp.emergencyId;
        const assessment = await this.initialAssessmentRepository.findOne({
          where: { emergency: { id: emergencyId } },
          relations: ['emergency', 'updatedBy'],
        });
        if (!assessment) {
          throw new NotFoundException('Evaluación inicial no encontrada.');
        }

        // Gana la última escritura, pero nunca en silencio (T4.1): el móvil envía solo los campos
        // que cambió, y se avisa cuáles pisó de una edición posterior a la que él conocía.
        const concurrent =
          !!op.baseUpdatedAt &&
          new Date(assessment.updatedAt).getTime() > new Date(op.baseUpdatedAt).getTime();
        if (!op.baseUpdatedAt) {
          this.logger.warn(
            `[initialAssessment:update] Edición sin baseUpdatedAt: se aplica sin comprobar conflictos. emergencyId=${emergencyId}`,
          );
        }

        const updated = await this.initialAssessmentService.update(emergencyId, op.dto, userId, userRole);
        if (!concurrent) return { id: updated.id };

        const overwrittenFields = Object.keys(op.dto).filter((key) => op.dto[key] !== undefined);
        await this.reportConcurrentEdit(
          emergencyId,
          userId,
          userRole,
          assessment.updatedBy ?? null,
          'la Evaluación Inicial',
          overwrittenFields,
        );
        return { id: updated.id, warning: 'CONCURRENT_EDIT', overwrittenFields };
      },
    },

    // -------------------------------------------------------------
    // Personal / Attend (T4.5)
    // -------------------------------------------------------------
    'attend:create': {
      dto: CreateAttendDto,
      idempotent: true,
      run: async (op, userId, userRole, rawOp) => {
        const emergencyId = op.emergencyId || rawOp.emergencyId;
        const payload = rawOp.payload || {};
        const chargeId = payload.chargeId || payload.charge || op.dto.charge;

        // Permisos primero: CI o manager+ (T4.5)
        await this.attendService.assertCanManageAttends(
          emergencyId,
          userId,
          userRole,
        );

        await this.assertNotCommanderCharge(chargeId);

        // Reintento de la misma alta: ya está guardada. Va antes que la búsqueda por persona, porque
        // si después se le cambió el cargo, el reintento no debe devolverle el anterior.
        const sameOp = await this.attendRepository.findOne({
          where: { clientGeneratedId: rawOp.clientGeneratedId },
        });
        if (sameOp) return { id: sameOp.id };

        // Persona ya asignada y activa en la misma emergencia
        const targetUserId = payload.userId || payload.user || op.dto.user;
        const existingActive = await this.attendRepository.findOne({
          where: {
            emergency: { id: emergencyId },
            user: { id: targetUserId },
            isActive: true,
            isDeleted: false,
          },
          relations: ['charge'],
        });

        if (existingActive) {
          if (existingActive.charge?.id === chargeId) {
            // Idempotente con mismo cargo
            return { id: existingActive.id };
          }
          // Distinto cargo: tratar como cambio de cargo con aviso CONCURRENT_EDIT
          const changedAt = utcDateHourToInstant(op.dto.date, op.dto.hour);
          await this.attendService.update(
            existingActive.id,
            { chargeId, ...(changedAt ? { changedAt: changedAt.toISOString() } : {}) },
            userId,
            userRole,
          );
          return {
            id: existingActive.id,
            warning: 'CONCURRENT_EDIT',
            details: ['El usuario ya estaba asignado; se actualizó a su nuevo cargo.'],
          };
        }

        const attend = await this.attendService.create(
          {
            user: targetUserId,
            emergency: emergencyId,
            charge: chargeId,
            date: op.dto.date || payload.date,
            hour: op.dto.hour || payload.hour,
          },
          userId,
          userRole,
          {
            id: rawOp.clientGeneratedId,
            clientGeneratedId: rawOp.clientGeneratedId,
          },
        );
        return { id: attend.id };
      },
    },

    'attend:update': {
      dto: UpdateAttendDto,
      needsId: true,
      run: async (op, userId, userRole) => {
        if (!op.dto.changedAt) {
          throw new BadRequestException(
            'changedAt es obligatorio en la sincronización: la hora real del cambio de cargo.',
          );
        }
        await this.assertNotCommanderCharge(op.dto.chargeId);
        let warning: 'CONCURRENT_EDIT' | undefined;
        if (op.baseUpdatedAt) {
          const current = await this.attendRepository.findOne({ where: { id: op.id } });
          if (current && new Date(current.updatedAt).getTime() > new Date(op.baseUpdatedAt).getTime()) {
            warning = 'CONCURRENT_EDIT';
          }
        }
        const updated = await this.attendService.update(
          op.id,
          op.dto,
          userId,
          userRole,
        );
        return { id: updated.id, warning };
      },
    },

    'attend:release': {
      dto: ReleaseAttendDto,
      needsId: true,
      run: async (op, userId, userRole, rawOp) => {
        if (!op.dto.releasedAt) {
          throw new BadRequestException(
            'releasedAt es obligatorio en la sincronización: la hora real de la liberación.',
          );
        }
        const id = op.id || rawOp.payload?.id;
        const updated = await this.attendService.release(
          id,
          op.dto,
          userId,
          userRole,
        );
        return { id: updated.id };
      },
    },

    // -------------------------------------------------------------
    // Formularios existentes
    // -------------------------------------------------------------
    'form201:create': {
      dto: CreateForm201Dto,
      idempotent: true,
      run: (op, userId, role) => this.form201Service.create(op.emergencyId, op.dto, userId, role),
    },
    'form201:update': {
      dto: UpdateForm201Dto,
      needsId: true,
      run: (op, userId, role) => this.form201Service.update(op.id, op.dto, userId, role),
    },
    'form207:create': {
      dto: CreateForm207Dto,
      idempotent: true,
      run: (op, userId, role) => this.form207Service.create(op.emergencyId, op.dto, userId, role),
    },
    'victim:create': {
      dto: CreateVictimDto,
      idempotent: true,
      run: (op) => this.victimService.create(op.dto),
    },
    'victim:update': {
      dto: UpdateVictimDto,
      needsId: true,
      run: (op, userId, role) => this.victimService.update(op.id, op.dto, userId, role),
    },
    'registration:create': {
      dto: CreateRegistrationDto,
      idempotent: true,
      run: (op, userId, role) => this.registrationService.create(op.form207Id, op.dto, userId, role),
    },
    'action:create': {
      dto: CreateActionDto,
      idempotent: true,
      run: (op, userId, role) => this.actionService.create(op.dto, userId, role),
    },
    'action:update': {
      dto: CreateActionDto,
      needsId: true,
      run: (op, userId, role) => this.actionService.update(op.id, op.dto, userId, role),
    },
  };

  constructor(
    @InjectRepository(EmergencyEntity)
    private readonly emergencyRepository: Repository<EmergencyEntity>,
    @InjectRepository(InitialAssessmentEntity)
    private readonly initialAssessmentRepository: Repository<InitialAssessmentEntity>,
    @InjectRepository(AttendEntity)
    private readonly attendRepository: Repository<AttendEntity>,
    @InjectRepository(ChargeEntity)
    private readonly chargeRepository: Repository<ChargeEntity>,
    @InjectRepository(EmergencyTypeEntity)
    private readonly emergencyTypeRepository: Repository<EmergencyTypeEntity>,
    @InjectRepository(HealthFacilityEntity)
    private readonly healthFacilityRepository: Repository<HealthFacilityEntity>,
    @InjectRepository(EquipmentEntity)
    private readonly equipmentRepository: Repository<EquipmentEntity>,
    @InjectRepository(VehicleEntity)
    private readonly vehicleRepository: Repository<VehicleEntity>,
    @InjectRepository(ResourceEntity)
    private readonly resourceRepository: Repository<ResourceEntity>,
    @InjectRepository(ActionEntity)
    private readonly actionRepository: Repository<ActionEntity>,
    @InjectRepository(Form207Entity)
    private readonly form207Repository: Repository<Form207Entity>,
    @InjectRepository(RegistrationEntity)
    private readonly registrationRepository: Repository<RegistrationEntity>,

    private readonly emergencyService: EmergencyService,
    private readonly initialAssessmentService: InitialAssessmentService,
    @Inject(forwardRef(() => AttendService))
    private readonly attendService: AttendService,
    private readonly form201Service: Form201Service,
    private readonly form207Service: Form207Service,
    private readonly victimService: VictimService,
    private readonly registrationService: RegistrationService,
    private readonly actionService: ActionService,
    private readonly notificationService: NotificationService,
    private readonly emergencyAccessService: EmergencyAccessService,
    @Inject(forwardRef(() => UserService))
    private readonly userService: UserService,
    @Inject(forwardRef(() => InstitutionService))
    private readonly institutionService: InstitutionService,
  ) {}

  /**
   * Procesa un lote de operaciones ordenadas.
   */
  async processBatch(
    syncBatchDto: SyncBatchDto,
    userId: string,
    userRole: string,
  ): Promise<SyncOperationResult[]> {
    const totalOps = syncBatchDto.operations?.length || 0;
    this.logger.log(
      `[processBatch] Iniciando procesamiento de lote de sincronización. userId=${userId}, operaciones=${totalOps}`,
    );

    const results: SyncOperationResult[] = [];
    const failedClientIds = new Set<string>();

    for (const op of syncBatchDto.operations ?? []) {
      const res = await this.processOperation(op, userId, userRole, failedClientIds);
      results.push(res);
      if (res.status === 'error') {
        failedClientIds.add(op.clientGeneratedId);
      }
    }

    const count = (status: SyncOperationResult['status']) =>
      results.filter((r) => r.status === status).length;
    this.logger.log(
      `[processBatch] Lote finalizado. Total=${totalOps}, Éxitos=${count('success')}, Errores=${count('error')}, Conflictos=${count('conflict')}`,
    );
    return results;
  }

  private async processOperation(
    op: SyncOperationDto,
    userId: string,
    userRole: string,
    failedClientIds: Set<string>,
  ): Promise<SyncOperationResult> {
    const base = {
      clientGeneratedId: op.clientGeneratedId,
      entity: op.entity,
      action: op.action,
    };
    const fail = (error: SyncErrorCode, details?: string[]): SyncOperationResult => {
      this.logger.warn(
        `[processBatch] Operación rechazada. clientGeneratedId=${op.clientGeneratedId}, entity=${op.entity}, action=${op.action}, error=${error}`,
      );
      return { ...base, status: 'error', error, ...(details?.length ? { details } : {}) };
    };

    // 0. Comprobar dependencias rotas en el mismo lote (T4.1)
    const payloadRefs = [
      op.emergencyId,
      op.payload?.emergencyId,
      op.payload?.emergency,
      op.payload?.form207Id,
      op.payload?.victimId,
      op.payload?.id,
    ].filter(Boolean);

    for (const ref of payloadRefs) {
      if (failedClientIds.has(ref)) {
        return fail(SyncErrorCode.DependencyFailed, [
          `Depende de la operación previa con ID ${ref} que falló en este lote.`,
        ]);
      }
    }

    // 1. Operación soportada
    const spec = this.operations[`${op.entity}:${op.action}`];
    if (!spec) return fail(SyncErrorCode.UnsupportedOperation);

    const payload: Record<string, any> = { ...(op.payload ?? {}) };
    const id: string | undefined = payload.id;
    if (spec.needsId && !id) return fail(SyncErrorCode.MissingId);

    // 2. Emergencia: debe existir y seguir abierta (salvo emergency:create)
    const emergencyId: string | undefined =
      op.emergencyId || payload.emergencyId || payload.emergency;

    if (op.entity !== 'emergency' || op.action !== 'create') {
      if (emergencyId) {
        const closed = await this.checkEmergency(emergencyId, op, userId);
        if (closed) return { ...base, ...closed };
      }
    }

    // 3. Validar el payload con el DTO correspondiente
    const form207Id: string | undefined = payload.form207Id;
    for (const field of BATCH_FIELDS) delete payload[field];

    if (spec.idempotent) payload.clientGeneratedId ??= op.clientGeneratedId;
    if (op.entity === 'action') {
      payload.emergency = emergencyId;
      if (op.action === 'create') payload.clientGeneratedId = op.clientGeneratedId;
    }

    // Adaptador de campos attend
    if (op.entity === 'attend' && op.action === 'create') {
      payload.user = payload.userId || payload.user;
      payload.charge = payload.chargeId || payload.charge;
      payload.emergency = emergencyId;
    }

    const { instance, errors } = await validateDto(spec.dto, payload);
    if (errors.length) return fail(SyncErrorCode.ValidationError, errors);

    // 4. Ejecutar con el usuario y el rol del lote
    try {
      const saved = await spec.run(
        { dto: instance, id, emergencyId, form207Id, baseUpdatedAt: op.baseUpdatedAt },
        userId,
        userRole,
        op,
      );

      if (!saved?.id) {
        return fail(SyncErrorCode.OperationFailed, ['La operación no devolvió el registro guardado.']);
      }

      this.logger.log(
        `[processBatch] Operación procesada con éxito. clientGeneratedId=${op.clientGeneratedId}, serverId=${saved.id}`,
      );

      return {
        ...base,
        status: 'success',
        serverId: saved.id,
        ...(saved.warning ? { warning: saved.warning } : {}),
        ...(saved.overwrittenFields ? { overwrittenFields: saved.overwrittenFields } : {}),
        ...(saved.details ? { details: saved.details } : {}),
        ...(saved.data ? { data: saved.data } : {}),
      };
    } catch (error) {
      const errMsg = error?.message || '';

      if (errMsg.includes('INVALID_OCCURRED_AT')) {
        return fail(SyncErrorCode.InvalidOccurredAt, [errMsg]);
      }
      if (errMsg.includes('REQUIRES_CONNECTION')) {
        return fail(SyncErrorCode.RequiresConnection, [errMsg]);
      }
      if (errMsg.includes('ID_CONFLICT')) {
        return fail(SyncErrorCode.IdConflict, [errMsg]);
      }

      this.logger.error(
        `[processBatch] Error procesando operación offline ${op.clientGeneratedId}: ${errMsg}`,
        error?.stack,
      );
      return fail(SyncErrorCode.OperationFailed, [this.messageOf(error)]);
    }
  }

  private async checkEmergency(
    emergencyId: string,
    op: SyncOperationDto,
    userId: string,
  ): Promise<Omit<SyncOperationResult, 'clientGeneratedId' | 'entity' | 'action'> | null> {
    let emergency: { state: EmergencyStatus; code?: string };
    try {
      emergency = await this.emergencyService.findOne(emergencyId);
    } catch (error) {
      if (error instanceof NotFoundException) {
        return { status: 'error', error: SyncErrorCode.EmergencyNotFound };
      }
      this.logger.warn(
        `[processBatch] No se pudo verificar el estado de la emergencia ${emergencyId}: ${error?.message}`,
      );
      return { status: 'error', error: SyncErrorCode.EmergencyCheckFailed };
    }

    if (emergency.state !== EmergencyStatus.Finished && emergency.state !== EmergencyStatus.Canceled) {
      return null;
    }

    const emgCode = emergency.code || emergencyId;
    this.logger.warn(
      `[processBatch] Conflicto de sync: la emergencia ${emgCode} está cerrada (${emergency.state}). op=${op.clientGeneratedId}`,
    );
    await this.notificationService.sendNotification({
      userId,
      type: 'sync_conflict',
      title: 'Conflicto de Sincronización Offline',
      message: `No se pudo sincronizar la operación de ${op.entity} debido a que la emergencia ${emgCode} ya se encuentra cerrada.`,
    });
    return { status: 'conflict', error: SyncErrorCode.EmergencyClosed };
  }

  private messageOf(error: unknown): string {
    if (error instanceof HttpException) {
      const response = error.getResponse() as any;
      const message = typeof response === 'string' ? response : response?.message;
      return Array.isArray(message) ? message.join('; ') : String(message ?? error.message);
    }
    return (error as any)?.message || 'Error inesperado al procesar la operación.';
  }

  /** Asignar o pasar a alguien al cargo de CI exige conexión: lo cubre el traspaso de mando (T4.5). */
  private async assertNotCommanderCharge(chargeId: string): Promise<void> {
    const charge = await this.chargeRepository.findOne({ where: { id: chargeId } });
    if (charge?.systemName === 'incident_commander') {
      throw new BadRequestException(
        'REQUIRES_CONNECTION: La asignación del Comandante del Incidente exige conexión.',
      );
    }
  }

  /**
   * Una edición sin conexión pisó otra posterior (T4.1): queda en la bitácora y se avisa a quien
   * hizo la edición pisada. Si falla, la edición no se revierte: solo se registra en el log.
   */
  private async reportConcurrentEdit(
    emergencyId: string,
    userId: string,
    userRole: string,
    previousEditor: { id: string; name?: string; lastName?: string } | null,
    what: string,
    fields: string[],
  ): Promise<void> {
    const fullName = (u?: { name?: string; lastName?: string } | null) =>
      [u?.name, u?.lastName].filter(Boolean).join(' ') || 'otra persona';
    try {
      const author = await this.userService.findOne(userId);
      const other = previousEditor && previousEditor.id !== userId ? previousEditor : null;
      const now = utcDateHour(new Date());
      const description =
        `Edición sin conexión de ${fullName(author)} aplicada sobre una edición posterior` +
        `${other ? ` de ${fullName(other)}` : ''} en ${what}: campos ${fields.join(', ')}.`;
      await this.actionService.create(
        { description, date: now.date, hour: now.hour, emergency: emergencyId } as any,
        userId,
        userRole,
      );
      if (other) {
        await this.notificationService.sendNotification({
          userId: other.id,
          emergencyId,
          type: 'sync_conflict',
          title: 'Una edición sin conexión cambió tus datos',
          message: `${fullName(author)} sincronizó cambios hechos sin conexión sobre ${what} que pisaron tu edición (campos: ${fields.join(', ')}).`,
        });
      }
    } catch (e) {
      this.logger.warn(`[reportConcurrentEdit] No se pudo registrar la edición concurrente: ${e?.message}`);
    }
  }

  // ---------------------------------------------------------------------------
  // Descargas offline (T4.6)
  // ---------------------------------------------------------------------------

  /**
   * Catálogos para trabajar sin conexión (T4.6.1).
   */
  async getCatalogs(sinceStr?: string) {
    const since = sinceStr ? new Date(sinceStr) : null;
    const serverTime = new Date().toISOString();

    const filterSince = <T extends { updatedAt?: Date; isDeleted?: boolean; id: string }>(
      items: T[],
    ): any[] => {
      if (!since) return items.filter((i) => !i.isDeleted);
      return items
        .filter((i) => !i.updatedAt || new Date(i.updatedAt).getTime() > since.getTime())
        .map((i) => (i.isDeleted ? { id: i.id, deleted: true } : i));
    };

    const charges = filterSince(await this.chargeRepository.find({ order: { level: 'ASC', weight: 'DESC' } }));
    const emergencyTypes = filterSince(await this.emergencyTypeRepository.find({ order: { name: 'ASC' } }));
    const healthFacilities = filterSince(await this.healthFacilityRepository.find({ order: { name: 'ASC' } }));
    const equipment = filterSince(await this.equipmentRepository.find({ order: { name: 'ASC' } }));
    const vehicles = filterSince(
      await this.vehicleRepository.find({ relations: ['load', 'load.equipment'], order: { code: 'ASC' } }),
    );
    const directoryRaw = await this.userService.searchDirectory('');
    const directory = directoryRaw.map((u) => ({
      id: u.id,
      name: u.name,
      lastName: u.lastName,
      grade: u.grade,
      isOperational: u.isOperational,
    }));
    const institution = await this.institutionService.find();
    const logoUrl = institution.logoFileName ? `/api/institution/logo/${institution.logoFileName}` : null;

    const departments = [
      { value: 'BENI', label: 'Beni' },
      { value: 'CHUQUISACA', label: 'Chuquisaca' },
      { value: 'COCHABAMBA', label: 'Cochabamba' },
      { value: 'LA_PAZ', label: 'La Paz' },
      { value: 'ORURO', label: 'Oruro' },
      { value: 'PANDO', label: 'Pando' },
      { value: 'POTOSI', label: 'Potosí' },
      { value: 'SANTA_CRUZ', label: 'Santa Cruz' },
      { value: 'TARIJA', label: 'Tarija' },
    ];

    return {
      serverTime,
      charges: charges.map((c) =>
        c.deleted
          ? c
          : {
              id: c.id,
              name: c.name,
              shortName: c.abbreviation,
              level: c.level,
              weight: c.weight,
              systemName: c.systemName,
            },
      ),
      emergencyTypes: emergencyTypes.map((t) =>
        t.deleted ? t : { id: t.id, name: t.name },
      ),
      departments,
      healthFacilities: healthFacilities.map((h) =>
        h.deleted ? h : { id: h.id, name: h.name },
      ),
      equipment: equipment.map((e) =>
        e.deleted
          ? e
          : {
              id: e.id,
              name: e.name,
              category: e.category,
              totalQuantity: e.totalQuantity,
              availableQuantity: e.availableQuantity,
              minQuantity: e.minQuantity,
            },
      ),
      vehicles: vehicles.map((v) =>
        v.deleted
          ? v
          : {
              id: v.id,
              code: v.code,
              vehicleType: v.vehicleType,
              plate: v.plate,
              status: v.status,
              load: v.load?.map((l: any) => ({
                equipmentId: l.equipment?.id,
                equipmentName: l.equipment?.name,
                quantity: l.quantity,
              })),
            },
      ),
      directory: directory.map((d: any) =>
        d.deleted
          ? d
          : {
              id: d.id,
              name: d.name,
              lastName: d.lastName,
              grade: d.grade,
              isOperational: d.isOperational,
            },
      ),
      institution: {
        name: institution.name,
        logoUrl,
        defaultDepartment: institution.defaultDepartment,
        timezone: getAppTimezone(),
      },
    };
  }

  /**
   * Emergencias abiertas en las que el usuario participa o que fueron creadas por él (T4.6.2).
   */
  async getMyEmergencies(userId: string, userRole: string) {
    const isManager = this.emergencyAccessService.isManagerOrAbove(userRole);
    const qb = this.emergencyRepository
      .createQueryBuilder('emergency')
      .select([
        'emergency.id',
        'emergency.code',
        'emergency.name',
        'emergency.state',
        'emergency.updatedAt',
      ])
      .where('emergency.isDeleted = false')
      .andWhere('emergency.state IN (:...openStates)', {
        openStates: [EmergencyStatus.Pending, EmergencyStatus.Active],
      });

    if (!isManager) {
      qb.leftJoin('emergency.attends', 'attend', 'attend.isActive = true AND attend.isDeleted = false')
        .leftJoin('emergency.user', 'creator')
        .andWhere('(attend.user_id = :userId OR creator.id = :userId)', { userId });
    }

    qb.orderBy('emergency.updatedAt', 'DESC');
    const emergencies = await qb.getMany();
    return emergencies.map((e) => ({
      id: e.id,
      code: e.code,
      name: e.name,
      state: e.state,
      updatedAt: e.updatedAt,
    }));
  }

  /**
   * Contenido completo de una emergencia para trabajar sin conexión (T4.6.3).
   */
  async getEmergencyBundle(emergencyId: string, userId: string, userRole: string, sinceStr?: string) {
    await this.emergencyAccessService.assertMember(
      emergencyId,
      userId,
      userRole,
      'No tienes acceso a esta emergencia.',
    );

    const since = sinceStr ? new Date(sinceStr) : null;
    const serverTime = new Date().toISOString();

    const emergency = await this.emergencyRepository.findOne({
      where: { id: emergencyId, isDeleted: false },
      relations: ['initialAssessment', 'user'],
    });
    if (!emergency) {
      throw new NotFoundException('Emergencia no encontrada.');
    }

    const attends = await this.attendRepository.find({
      where: { emergency: { id: emergencyId }, isActive: true, isDeleted: false },
      relations: ['user', 'charge'],
    });

    const form201s = await this.form201Service.findByEmergency(emergencyId);

    // Privacidad de víctimas (decisión 18): sin permiso no viajan ni las planillas ni los pacientes.
    let canViewPatients = true;
    try {
      await this.emergencyAccessService.assertCanViewPatients(emergencyId, userId, userRole);
    } catch (error) {
      if (!(error instanceof ForbiddenException)) throw error;
      canViewPatients = false;
    }

    // Con `since` se consultan también los borrados: el teléfono los recibe como bajas.
    const notDeleted = since ? {} : { isDeleted: false };
    const form207s = canViewPatients
      ? await this.form207Repository.find({
          where: { emergency: { id: emergencyId }, ...notDeleted },
          relations: ['user'],
          order: { createdAt: 'ASC' },
        })
      : [];
    const registrations = form207s.length
      ? await this.registrationRepository.find({
          where: { form207: { id: In(form207s.map((f) => f.id)) } },
          relations: ['victim', 'form207', 'transferDestination', 'user'],
          order: { createdAt: 'ASC' },
        })
      : [];
    const victims = [
      ...new Map(registrations.filter((r) => r.victim).map((r) => [r.victim.id, r.victim])).values(),
    ];

    const actions = await this.actionRepository.find({
      where: { emergency: { id: emergencyId }, ...notDeleted },
      relations: ['user'],
      order: { occurredAt: 'ASC', createdAt: 'ASC' },
    });

    const resources = await this.resourceRepository.find({
      where: { emergency: { id: emergencyId }, ...notDeleted },
      relations: ['equipment'],
    });

    const filterSince = <T extends { updatedAt?: Date; isDeleted?: boolean; id: string }>(
      items: T[],
      shape: (item: T) => object = (item) => item,
    ): any[] => {
      if (!since) return items.filter((i) => !i.isDeleted).map(shape);
      return items
        .filter((i) => !i.updatedAt || new Date(i.updatedAt).getTime() > since.getTime())
        .map((i) => (i.isDeleted ? { id: i.id, deleted: true } : shape(i)));
    };
    const person = (u?: { id: string; name?: string; lastName?: string; grade?: string } | null) =>
      u ? { id: u.id, name: u.name, lastName: u.lastName, grade: u.grade } : null;

    return {
      serverTime,
      emergency: {
        id: emergency.id,
        code: emergency.code,
        name: emergency.name,
        state: emergency.state,
        date: emergency.date,
        hour: emergency.hour,
        type: emergency.type,
        location_description: emergency.location_description,
        department: emergency.department,
        municipality: emergency.municipality,
        district: emergency.district,
        firstArrivalAt: emergency.firstArrivalAt,
        coordinates: emergency.coordinates,
        coordinates_pc: emergency.coordinates_pc,
        coordinates_e: emergency.coordinates_e,
        timezone: emergency.timezone,
        syncedAt: emergency.syncedAt,
        updatedAt: emergency.updatedAt,
      },
      initialAssessment: emergency.initialAssessment
        ? {
            id: emergency.initialAssessment.id,
            hazard_type: emergency.initialAssessment.hazard_type,
            nature_of_incident: emergency.initialAssessment.nature_of_incident,
            threats: emergency.initialAssessment.threats,
            affected_area: emergency.initialAssessment.affected_area,
            isolation: emergency.initialAssessment.isolation,
            severity_level: emergency.initialAssessment.severity_level,
            affected_people_estimated: emergency.initialAssessment.affected_people_estimated,
            situation_description: emergency.initialAssessment.situation_description,
            weather_conditions: emergency.initialAssessment.weather_conditions,
            updatedAt: emergency.initialAssessment.updatedAt,
          }
        : null,
      attends: attends.map((a) => ({
        id: a.id,
        date: a.date,
        hour: a.hour,
        occurredAt: a.occurredAt,
        isActive: a.isActive,
        releasedAt: a.releasedAt,
        chargeSystemName: a.chargeSystemName,
        user: {
          id: a.user?.id,
          name: a.user?.name,
          lastName: a.user?.lastName,
          grade: a.user?.grade,
        },
        charge: {
          id: a.charge?.id,
          name: a.charge?.name,
          shortName: a.charge?.abbreviation,
          systemName: a.charge?.systemName,
        },
      })),
      form201s: filterSince(form201s as any[]),
      form207s: filterSince(form207s, ({ user, ...f }) => ({ ...f, user: person(user) })),
      // Los registros de triage no se editan ni se borran: con `since`, los creados después.
      registrations: registrations
        .filter((r) => !since || new Date(r.createdAt).getTime() > since.getTime())
        .map(({ victim, form207, user, transferDestination, ...r }) => ({
          ...r,
          victimId: victim?.id,
          form207Id: form207?.id,
          transferDestination: transferDestination
            ? { id: transferDestination.id, name: transferDestination.name }
            : null,
          user: person(user),
        })),
      victims: filterSince(victims, ({ registrations: _r, ...v }) => v),
      actions: filterSince(actions, ({ user, ...a }) => ({ ...a, user: person(user) })),
      resources: filterSince(resources),
    };
  }
}
