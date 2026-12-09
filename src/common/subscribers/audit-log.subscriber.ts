import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  DataSource,
  EntitySubscriberInterface,
  EventSubscriber,
  InsertEvent,
  RemoveEvent,
  UpdateEvent,
} from 'typeorm';
import { instanceToPlain } from 'class-transformer';
import { AuditLogService } from '../services/audit-log.service';
import { AuditLogEntity } from '../entities/audit-log.entity';
import { getAuditContext } from '../utils/audit-context.util';

/**
 * Entidades que se auditan: las **administrativas**, que no tienen otro rastro (T6.1).
 *
 * Antes se auditaban todas, y `audit_log` terminaba con una copia de los datos de salud de las
 * víctimas (fuera de las reglas de acceso del 207), los `token_hash` de cada inicio de sesión y una
 * fila por cada entrada de bitácora o notificación. El dominio de la emergencia ya tiene su propio
 * registro (bitácora, `organization_change`, historial de triage) y no se duplica.
 *
 * Una entidad administrativa nueva se agrega aquí (y a la lista de la migración AuditLogScope).
 */
export const AUDITED_ENTITIES: ReadonlySet<string> = new Set([
  'UserEntity',
  'InstitutionEntity',
  'ChargeEntity',
  'EquipmentEntity',
  'VehicleEntity',
  'VehicleLoadItemEntity',
  'HealthFacilityEntity',
  'SystemSettingEntity',
]);

/** Campos que nunca se guardan, aunque la entidad se audite: contraseñas, tokens y secretos. */
const SENSITIVE_FIELD = /(password|token|secret)/i;

/** Marcas de tiempo que cambian en cada guardado y no dicen nada de quién cambió qué. */
const IGNORED_ON_UPDATE = new Set(['updatedAt', 'createdAt']);

/** Quita los campos sensibles a cualquier profundidad (las relaciones cargadas también). */
export function redactSensitive(value: unknown): any {
  if (Array.isArray(value)) return value.map(redactSensitive);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => !SENSITIVE_FIELD.test(key))
        .map(([key, inner]) => [key, redactSensitive(inner)]),
    );
  }
  return value;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * En una edición, solo los campos que cambiaron, antes y después. Se recorren los campos de la
 * edición (`repository.update` trae solo los que se fijan; `save`, la entidad entera).
 */
export function changedFields(
  before: Record<string, any> | null,
  after: Record<string, any> | null,
): { oldValues: Record<string, any>; newValues: Record<string, any> } {
  const oldValues: Record<string, any> = {};
  const newValues: Record<string, any> = {};
  for (const key of Object.keys(after ?? {})) {
    if (IGNORED_ON_UPDATE.has(key)) continue;
    const previous = before?.[key];
    const next = after[key];
    if (next === undefined || same(previous, next)) continue;
    oldValues[key] = previous ?? null;
    newValues[key] = next;
  }
  return { oldValues, newValues };
}

@Injectable()
@EventSubscriber()
export class AuditLogSubscriber
  implements EntitySubscriberInterface, OnApplicationBootstrap
{
  private readonly logger = new Logger('AuditLogSubscriber');

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly auditLogService: AuditLogService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    this.dataSource.subscribers.push(this);
  }

  private shouldSkip(target: unknown): boolean {
    if (target === AuditLogEntity) return true;
    return !AUDITED_ENTITIES.has(this.getTargetName(target));
  }

  private getTargetName(target: unknown): string {
    if (typeof target === 'string') return target;
    if (typeof target === 'function') return (target as { name: string }).name;
    if (target && typeof target === 'object' && 'name' in target) {
      return String((target as { name: unknown }).name);
    }
    return '';
  }

  private snapshot(entity: unknown): Record<string, any> | null {
    if (!entity) return null;
    try {
      // instanceToPlain respeta los @Exclude de la entidad; redactSensitive cubre el resto.
      return redactSensitive(instanceToPlain(entity));
    } catch {
      return null;
    }
  }

  afterInsert(event: InsertEvent<any>): Promise<void> | void {
    if (this.shouldSkip(event.metadata.target)) return;
    const context = getAuditContext();
    return this.auditLogService.log({
      userId: context?.userId,
      userRole: context?.userRole,
      ipAddress: context?.ipAddress,
      eventType: 'CREATE',
      entityName: this.getTargetName(event.metadata.target),
      entityId: event.entity?.id ?? event.entityId?.id,
      newValues: this.snapshot(event.entity),
    });
  }

  async beforeUpdate(event: UpdateEvent<any>): Promise<void> {
    if (this.shouldSkip(event.metadata.target)) return;
    const context = getAuditContext();
    let entityId =
      event.entity?.id ?? event.databaseEntity?.id ?? context?.entityId;
    let oldValues = event.databaseEntity ?? null;
    if (!oldValues && entityId) {
      try {
        oldValues = await event.manager.findOne(event.metadata.target as any, {
          where: { id: entityId },
        });
      } catch (error) {
        this.logger.error(
          'No se pudieron obtener los valores previos para auditoría',
          error,
        );
      }
    }
    if (!entityId) entityId = oldValues?.id;
    const oldIsDeleted = Boolean(oldValues?.isDeleted);
    const newIsDeleted = Boolean(event.entity?.isDeleted);
    const isSoftDelete = newIsDeleted && !oldIsDeleted;
    const before = this.snapshot(oldValues);
    if (isSoftDelete) {
      return this.auditLogService.log({
        userId: context?.userId,
        userRole: context?.userRole,
        ipAddress: context?.ipAddress,
        eventType: 'DELETE',
        entityName: this.getTargetName(event.metadata.target),
        entityId,
        oldValues: before,
        newValues: null,
      });
    }
    // Solo lo que cambió: guardar la foto entera escondía el cambio entre decenas de campos.
    const { oldValues: changedBefore, newValues: changedAfter } = changedFields(
      before,
      this.snapshot(event.entity),
    );
    if (!Object.keys(changedAfter).length) return; // un guardado sin cambios no es un evento
    return this.auditLogService.log({
      userId: context?.userId,
      userRole: context?.userRole,
      ipAddress: context?.ipAddress,
      eventType: 'UPDATE',
      entityName: this.getTargetName(event.metadata.target),
      entityId,
      oldValues: changedBefore,
      newValues: changedAfter,
    });
  }

  beforeRemove(event: RemoveEvent<any>): Promise<void> | void {
    if (this.shouldSkip(event.metadata.target)) return;
    const context = getAuditContext();
    return this.auditLogService.log({
      userId: context?.userId,
      userRole: context?.userRole,
      ipAddress: context?.ipAddress,
      eventType: 'DELETE',
      entityName: this.getTargetName(event.metadata.target),
      entityId:
        event.entity?.id ?? event.entityId?.id ?? event.databaseEntity?.id,
      oldValues: this.snapshot(event.databaseEntity ?? event.entity),
    });
  }
}
