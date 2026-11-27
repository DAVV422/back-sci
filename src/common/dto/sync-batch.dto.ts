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

export class SyncOperationDto {
  @ApiProperty({
    example: 'form207',
    enum: ['form201', 'form207', 'victim', 'registration', 'action'],
    description: 'Entidad de la operación',
  })
  @IsNotEmpty()
  @IsEnum(['form201', 'form207', 'victim', 'registration', 'action'])
  entity: 'form201' | 'form207' | 'victim' | 'registration' | 'action';

  @ApiProperty({
    example: 'create',
    enum: ['create', 'update'],
    description: 'Tipo de acción',
  })
  @IsNotEmpty()
  @IsEnum(['create', 'update'])
  action: 'create' | 'update';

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
 * Códigos de error del lote. El móvil decide con ellos qué hacer con cada operación de su cola:
 * reintentar (`EMERGENCY_CHECK_FAILED`, `OPERATION_FAILED`), avisar y descartar (el resto), o
 * guardarla como respaldo local (`SYNC_CONFLICT_EMERGENCY_CLOSED`).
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
}

export interface SyncOperationResult {
  clientGeneratedId: string;
  entity: string;
  action: string;
  status: 'success' | 'conflict' | 'error';
  serverId?: string;
  error?: SyncErrorCode;
  /** Detalle legible: campos inválidos o el mensaje del servicio. */
  details?: string[];
}
