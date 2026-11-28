import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsEnum,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  ValidateNested,
} from 'class-validator';

export const SYNC_ENTITIES = [
  'emergency',
  'initialAssessment',
  'attend',
  'form201',
  'form207',
  'victim',
  'registration',
  'action',
] as const;

export type SyncEntity = (typeof SYNC_ENTITIES)[number];

export const SYNC_ACTIONS = ['create', 'update', 'release', 'arrival'] as const;

export type SyncAction = (typeof SYNC_ACTIONS)[number];

export class SyncOperationDto {
  @ApiProperty({
    example: 'form207',
    enum: SYNC_ENTITIES,
    description: 'Entidad de la operación',
  })
  @IsNotEmpty()
  @IsEnum(SYNC_ENTITIES)
  entity: SyncEntity;

  @ApiProperty({
    example: 'create',
    enum: SYNC_ACTIONS,
    description: 'Tipo de acción',
  })
  @IsNotEmpty()
  @IsEnum(SYNC_ACTIONS)
  action: SyncAction;

  @ApiProperty({
    example: '01b9bbf4-41a6-4820-abd4-9df61a2d6356',
    description: 'ID único generado en el cliente móvil/offline',
  })
  @IsNotEmpty()
  @IsUUID()
  clientGeneratedId: string;

  @ApiProperty({
    example: '01b9bbf4-41a6-4820-abd4-9df61a2d6356',
    description: 'ID de la emergencia asociada (opcional, requerido para validar cierres)',
    required: false,
  })
  @IsOptional()
  @IsUUID()
  emergencyId?: string;

  @ApiProperty({
    example: '2026-11-28T12:00:00.000Z',
    description: 'Fecha/hora de la última versión conocida en el cliente para detección de conflictos',
    required: false,
  })
  @IsOptional()
  baseUpdatedAt?: string | Date;

  @ApiProperty({
    example: {},
    description: 'Payload de datos de la entidad',
  })
  @IsNotEmpty()
  @IsObject()
  payload: any;
}

export class SyncBatchDto {
  @ApiProperty({
    type: [SyncOperationDto],
    description: 'Lista ordenada de operaciones offline a sincronizar',
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SyncOperationDto)
  operations: SyncOperationDto[];
}

/**
 * Códigos de error del lote (T2.2, T4.1, T4.3, T4.5). El móvil decide con ellos qué hacer
 * con cada operación de su cola.
 */
export enum SyncErrorCode {
  /** La emergencia se cerró mientras el teléfono no tenía conexión. */
  EmergencyClosed = 'SYNC_CONFLICT_EMERGENCY_CLOSED',
  /** El `payload` no cumple el DTO del endpoint equivalente; ver `details`. */
  ValidationError = 'VALIDATION_ERROR',
  /** La combinación entidad/acción no existe en el lote. */
  UnsupportedOperation = 'UNSUPPORTED_OPERATION',
  /** Una edición llegó sin `payload.id`. */
  MissingId = 'MISSING_ID',
  /** La emergencia indicada no existe. */
  EmergencyNotFound = 'EMERGENCY_NOT_FOUND',
  /** No se pudo comprobar el estado de la emergencia: conviene reintentar. */
  EmergencyCheckFailed = 'EMERGENCY_CHECK_FAILED',
  /** El servicio rechazó la operación (permisos, reglas de negocio); el mensaje va en `details`. */
  OperationFailed = 'OPERATION_FAILED',
  /** Una operación previa de la que dependía esta falló en el mismo lote (T4.1). */
  DependencyFailed = 'DEPENDENCY_FAILED',
  /** El ID proporcionado choca con una entidad existente de otro ámbito (T4.1). */
  IdConflict = 'ID_CONFLICT',
  /** La hora de la emergencia o arribo es inválida (> 5 min en futuro o > 7 días en pasado) (T4.3). */
  InvalidOccurredAt = 'INVALID_OCCURRED_AT',
  /** La operación exige conexión en línea y no se permite por el lote (ej. asignar CI o traspaso) (T4.5). */
  RequiresConnection = 'REQUIRES_CONNECTION',
}

export interface SyncOperationResult {
  clientGeneratedId: string;
  entity: string;
  action: string;
  status: 'success' | 'conflict' | 'error';
  serverId?: string;
  error?: SyncErrorCode;
  warning?: 'CONCURRENT_EDIT';
  overwrittenFields?: string[];
  /** Detalle legible: campos inválidos o el mensaje del servicio. */
  details?: string[];
  /** Datos serializados devueltos en altas (ej. código EMG-xxx). */
  data?: any;
}
