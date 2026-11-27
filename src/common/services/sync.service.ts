import { HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ClassConstructor } from 'class-transformer';
import {
  SyncBatchDto,
  SyncErrorCode,
  SyncOperationDto,
  SyncOperationResult,
} from '../dto/sync-batch.dto';
import { validateDto } from '../validation/validation-options';
import { EmergencyService } from '../../organization_module/emergency/services/emergency.service';
import { Form201Service } from '../../incident_module/form-201/services/form-201.service';
import { Form207Service } from '../../victim_registry_module/form-207/services/form-207.service';
import { VictimService } from '../../victim_registry_module/victim/services/victim.service';
import { RegistrationService } from '../../victim_registry_module/registration/services/registration.service';
import { ActionService } from '../../incident_module/action/services/action.service';
import { NotificationService } from '../../notification/services/notification.service';
import { EmergencyStatus } from '../../organization_module/emergency/enums/emergency-status.enum';
import { CreateForm201Dto } from '../../incident_module/form-201/dto/create-form-201.dto';
import { UpdateForm201Dto } from '../../incident_module/form-201/dto/update-form-201.dto';
import { CreateForm207Dto } from '../../victim_registry_module/form-207/dto/create-form-207.dto';
import { CreateVictimDto } from '../../victim_registry_module/victim/dto/create-victim.dto';
import { UpdateVictimDto } from '../../victim_registry_module/victim/dto/update-victim.dto';
import { CreateRegistrationDto } from '../../victim_registry_module/registration/dto/create-registration.dto';
import { CreateActionDto } from '../../incident_module/action/dto/create-action.dto';

/** Lo que una operación necesita, ya validado, para llamar a su servicio. */
interface PreparedOperation {
  /** `payload` convertido al DTO del endpoint equivalente: sin propiedades no declaradas. */
  dto: any;
  /** `payload.id` de las ediciones. */
  id?: string;
  emergencyId?: string;
  /** Planilla 207 de un registro de triage (`payload.form207Id`). */
  form207Id?: string;
}

interface SyncOperationSpec {
  /** El mismo DTO que usa el endpoint web de esa operación. */
  dto: ClassConstructor<object>;
  /** Las ediciones necesitan `payload.id`. */
  needsId?: boolean;
  /** El DTO acepta `clientGeneratedId`: en las altas se completa con el de la operación. */
  idempotent?: boolean;
  /** Ejecuta la operación con el usuario y el rol del lote. */
  run: (op: PreparedOperation, userId: string, userRole: string) => Promise<{ id?: string } | null>;
}

/** Campos del `payload` que no son del DTO, sino del lote: se sacan antes de validar. */
const BATCH_FIELDS = ['id', 'form207Id', 'emergencyId'] as const;

@Injectable()
export class SyncService {
  private readonly logger = new Logger('SyncService');

  /**
   * Única lista de operaciones que acepta el lote. Lo que no está aquí responde
   * `UNSUPPORTED_OPERATION`: antes caía sin rama y se informaba como éxito sin haber hecho nada.
   */
  private readonly operations: Record<string, SyncOperationSpec> = {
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
      // Una víctima suelta no se asocia a ninguna emergencia hasta su primer registro de triage,
      // que sí exige cargo (EACV, LUMED, CI o manager+). Igual que `POST /victim`.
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
      // `PATCH /action/:id` también valida contra CreateActionDto.
      dto: CreateActionDto,
      needsId: true,
      run: (op, userId, role) => this.actionService.update(op.id, op.dto, userId, role),
    },
  };

  constructor(
    private readonly emergencyService: EmergencyService,
    private readonly form201Service: Form201Service,
    private readonly form207Service: Form207Service,
    private readonly victimService: VictimService,
    private readonly registrationService: RegistrationService,
    private readonly actionService: ActionService,
    private readonly notificationService: NotificationService,
  ) {}

  /**
   * `userRole` es obligatorio: los servicios solo aplican las validaciones tácticas cuando
   * reciben el rol, y una operación offline debe pasar por las mismas reglas que la web.
   * Cada operación se procesa y confirma por separado: una que falla no corta el resto del lote.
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
    for (const op of syncBatchDto.operations ?? []) {
      results.push(await this.processOperation(op, userId, userRole));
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

    this.logger.log(
      `[processBatch] Procesando op. clientGeneratedId=${op.clientGeneratedId}, entity=${op.entity}, action=${op.action}`,
    );

    // 1. Operación soportada.
    const spec = this.operations[`${op.entity}:${op.action}`];
    if (!spec) return fail(SyncErrorCode.UnsupportedOperation);

    const payload: Record<string, any> = { ...(op.payload ?? {}) };
    const id: string | undefined = payload.id;
    if (spec.needsId && !id) return fail(SyncErrorCode.MissingId);

    // 2. Emergencia: debe existir y seguir abierta.
    const emergencyId: string | undefined =
      op.emergencyId || payload.emergencyId || payload.emergency;
    if (emergencyId) {
      const closed = await this.checkEmergency(emergencyId, op, userId);
      if (closed) return { ...base, ...closed };
    }

    // 3. Validar el payload con el DTO del endpoint equivalente.
    const form207Id: string | undefined = payload.form207Id;
    for (const field of BATCH_FIELDS) delete payload[field];
    // La idempotencia del lote es por `clientGeneratedId`: un reintento devuelve lo ya creado.
    if (spec.idempotent) payload.clientGeneratedId ??= op.clientGeneratedId;
    if (op.entity === 'action') {
      payload.emergency = emergencyId;
      if (op.action === 'create') payload.clientGeneratedId = op.clientGeneratedId;
    }
    const { instance, errors } = await validateDto(spec.dto, payload);
    if (errors.length) return fail(SyncErrorCode.ValidationError, errors);

    // 4. Ejecutar con el usuario y el rol del lote.
    try {
      const saved = await spec.run({ dto: instance, id, emergencyId, form207Id }, userId, userRole);
      if (!saved?.id) {
        return fail(SyncErrorCode.OperationFailed, ['La operación no devolvió el registro guardado.']);
      }
      this.logger.log(
        `[processBatch] Operación procesada con éxito. clientGeneratedId=${op.clientGeneratedId}, serverId=${saved.id}`,
      );
      return { ...base, status: 'success', serverId: saved.id };
    } catch (error) {
      this.logger.error(
        `[processBatch] Error procesando operación offline ${op.clientGeneratedId}: ${error?.message}`,
        error?.stack,
      );
      return fail(SyncErrorCode.OperationFailed, [this.messageOf(error)]);
    }
  }

  /**
   * Devuelve el resultado a informar si la operación no puede seguir por su emergencia (cerrada,
   * inexistente o imposible de verificar), o `null` si está abierta.
   */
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
      // Antes el fallo solo se registraba y la operación seguía como si la emergencia estuviera
      // abierta. Ahora se informa para que el móvil reintente.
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

  /** Mensaje para el móvil: el de la excepción HTTP (ya en español y sin datos internos). */
  private messageOf(error: unknown): string {
    if (error instanceof HttpException) {
      const response = error.getResponse() as any;
      const message = typeof response === 'string' ? response : response?.message;
      return Array.isArray(message) ? message.join('; ') : String(message ?? error.message);
    }
    return 'Error inesperado al procesar la operación.';
  }
}
