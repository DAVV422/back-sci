import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';

import { EmergencyTypeEntity } from '../entities/emergency-type.entity';
import { EmergencyEntity } from '../../emergency/entities/emergency.entity';
import { EquipmentEntity } from '../../equipment/entities/equipment.entity';
import { UNCLASSIFIED_TYPE } from '../../emergency/close-requirements';
import { cleanName, normalizeName } from '../../../common/utils/normalize-name.util';
import { handlerError } from '../../../common/utils/handlerError.utils';

export const EMERGENCY_TYPE_NAME_MAX = 50;

export interface EmergencyTypeUsage {
  id: string;
  name: string;
  /** Emergencias vigentes (no borradas) con este tipo. */
  emergencies: number;
  /** Equipos que lo listan entre sus tipos de uso. */
  equipment: number;
  /** «Sin clasificar»: no se renombra ni se fusiona. */
  isUnclassified: boolean;
}

/**
 * Catálogo de tipos de emergencia (T1.2). El contrato de la emergencia no cambia: se sigue enviando
 * `type` como texto, y aquí se resuelve a su tipo del catálogo (o se crea).
 */
@Injectable()
export class EmergencyTypeService {
  private readonly logger = new Logger('EmergencyTypeService');

  constructor(
    @InjectRepository(EmergencyTypeEntity)
    private readonly repository: Repository<EmergencyTypeEntity>,
    private readonly dataSource: DataSource,
  ) {}

  /** Autocompletado: por parte del nombre, sin tildes ni mayúsculas; los más usados primero. */
  async search(term: string, limit = 10): Promise<{ id: string; name: string }[]> {
    const normalized = normalizeName(term);
    const params: unknown[] = [Math.min(Math.max(limit, 1), 20)];
    let filter = '';
    if (normalized) {
      params.push(`%${normalized.replace(/[%_\\]/g, '\\$&')}%`);
      filter = `AND t.normalized_name LIKE $2`;
    }
    return this.repository.query(
      `SELECT t.id, t.name
         FROM emergency_type t
         LEFT JOIN emergency e ON e.type_id = t.id AND e.is_deleted = false
        WHERE t.is_deleted = false ${filter}
        GROUP BY t.id, t.name
        ORDER BY (t.name = '${UNCLASSIFIED_TYPE}') ASC, COUNT(e.id) DESC, t.name ASC
        LIMIT $1`,
      params,
    );
  }

  /**
   * El tipo con ese nombre (sin distinguir tildes ni mayúsculas) o uno nuevo. Vacío → «Sin
   * clasificar». Seguro ante dos altas simultáneas y dentro de una transacción: el `ON CONFLICT`
   * no aborta la transacción como lo haría un error de índice único.
   */
  async findOrCreate(rawName: string | null | undefined, manager?: EntityManager): Promise<EmergencyTypeEntity> {
    const name = cleanName(rawName) || UNCLASSIFIED_TYPE;
    if (name.length > EMERGENCY_TYPE_NAME_MAX) {
      throw new BadRequestException(`El tipo de emergencia admite hasta ${EMERGENCY_TYPE_NAME_MAX} caracteres.`);
    }
    const repo = manager ? manager.getRepository(EmergencyTypeEntity) : this.repository;
    const normalizedName = normalizeName(name);
    const existing = await repo.findOne({ where: { normalizedName, isDeleted: false } });
    if (existing) return existing;
    await repo.query(
      `INSERT INTO emergency_type (name, normalized_name) VALUES ($1, $2)
       ON CONFLICT (normalized_name) WHERE NOT is_deleted DO NOTHING`,
      [name, normalizedName],
    );
    const created = await repo.findOne({ where: { normalizedName, isDeleted: false } });
    this.logger.log(`[findOrCreate] Tipo de emergencia: id=${created?.id}, name=${created?.name}`);
    return created;
  }

  /**
   * Nombres canónicos para los tipos de uso de un equipo: cada nombre pasa por el catálogo (y se
   * agrega si no estaba), sin repetidos. Así la fusión y el renombrado los encuentran.
   */
  async canonicalNames(names: readonly string[] | null | undefined, manager?: EntityManager): Promise<string[]> {
    const result: string[] = [];
    for (const raw of names ?? []) {
      if (!cleanName(raw)) continue;
      const type = await this.findOrCreate(raw, manager);
      if (!result.includes(type.name)) result.push(type.name);
    }
    return result;
  }

  /** Pantalla de administración: cada tipo con sus emergencias y equipos. */
  async usage(): Promise<EmergencyTypeUsage[]> {
    const rows: { id: string; name: string; normalized_name: string; emergencies: string }[] = await this.repository.query(
      `SELECT t.id, t.name, t.normalized_name, COUNT(e.id) AS emergencies
         FROM emergency_type t
         LEFT JOIN emergency e ON e.type_id = t.id AND e.is_deleted = false
        WHERE t.is_deleted = false
        GROUP BY t.id
        ORDER BY COUNT(e.id) DESC, t.name ASC`,
    );
    const equipmentCount = await this.equipmentCountByType();
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      emergencies: Number(r.emergencies),
      equipment: equipmentCount.get(r.normalized_name) ?? 0,
      isUnclassified: r.normalized_name === normalizeName(UNCLASSIFIED_TYPE),
    }));
  }

  /** Corrige la escritura. Si ya existe otro con ese nombre, hay que fusionar. */
  async rename(id: string, rawName: string): Promise<EmergencyTypeEntity> {
    try {
      const type = await this.findActive(id);
      this.assertNotUnclassified(type, 'renombrar');
      const name = cleanName(rawName);
      if (!name) throw new BadRequestException('El nombre no puede estar vacío.');
      const normalizedName = normalizeName(name);
      if (normalizedName === normalizeName(UNCLASSIFIED_TYPE)) {
        throw new BadRequestException(`«${UNCLASSIFIED_TYPE}» está reservado. Para mover sus emergencias, fusiona.`);
      }
      const clash = await this.repository.findOne({ where: { normalizedName, isDeleted: false } });
      if (clash && clash.id !== type.id) {
        throw new ConflictException(`Ya existe el tipo «${clash.name}». Para unirlos, usa «Fusionar en…».`);
      }
      if (type.name === name) return type;
      const previous = type.name;
      await this.dataSource.transaction(async (manager) => {
        type.name = name;
        type.normalizedName = normalizedName;
        await manager.save(type);
        await manager.update(EmergencyEntity, { typeId: type.id }, { type: name });
        await this.replaceInEquipment(manager, [previous], name);
      });
      this.logger.log(`[rename] Tipo renombrado: «${previous}» → «${name}». id=${id}`);
      return type;
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  /**
   * Fusiona `id` en `intoId`: sus emergencias y equipos pasan al tipo que queda, y el origen se da
   * de baja (deja de aparecer en el autocompletado). Todo en una transacción.
   */
  async merge(id: string, intoId: string): Promise<{ moved: number; into: EmergencyTypeEntity }> {
    try {
      if (id === intoId) throw new BadRequestException('No se puede fusionar un tipo en sí mismo.');
      const source = await this.findActive(id);
      const target = await this.findActive(intoId);
      this.assertNotUnclassified(source, 'fusionar');
      const moved = await this.dataSource.transaction(async (manager) => {
        const result = await manager.update(EmergencyEntity, { typeId: source.id }, { typeId: target.id, type: target.name });
        await this.replaceInEquipment(manager, [source.name], target.name);
        source.isDeleted = true;
        await manager.save(source);
        return result.affected ?? 0;
      });
      this.logger.log(`[merge] «${source.name}» fusionado en «${target.name}»: ${moved} emergencias. `);
      return { moved, into: target };
    } catch (error) {
      handlerError(error, this.logger);
    }
  }

  private async findActive(id: string): Promise<EmergencyTypeEntity> {
    const type = await this.repository.findOne({ where: { id, isDeleted: false } });
    if (!type) throw new NotFoundException('Tipo de emergencia no encontrado.');
    return type;
  }

  private assertNotUnclassified(type: EmergencyTypeEntity, action: string): void {
    if (type.normalizedName === normalizeName(UNCLASSIFIED_TYPE)) {
      throw new BadRequestException(`«${UNCLASSIFIED_TYPE}» no se puede ${action}: es el tipo de las emergencias registradas sin tipo.`);
    }
  }

  /** Cambia en los tipos de uso de cada equipo los nombres viejos (sin distinguir escritura) por el nuevo. */
  private async replaceInEquipment(manager: EntityManager, oldNames: string[], newName: string): Promise<void> {
    const keys = new Set(oldNames.map(normalizeName));
    const equipment = await manager.find(EquipmentEntity, { where: { isDeleted: false } });
    for (const item of equipment) {
      const current = item.emergencyTypes ?? [];
      if (!current.some((t) => keys.has(normalizeName(t)))) continue;
      const next: string[] = [];
      for (const t of current) {
        const value = keys.has(normalizeName(t)) ? newName : t;
        if (!next.some((n) => normalizeName(n) === normalizeName(value))) next.push(value);
      }
      await manager.update(EquipmentEntity, item.id, { emergencyTypes: next });
    }
  }

  private async equipmentCountByType(): Promise<Map<string, number>> {
    const equipment = await this.dataSource.getRepository(EquipmentEntity).find({ where: { isDeleted: false } });
    const counts = new Map<string, number>();
    for (const item of equipment) {
      for (const key of new Set((item.emergencyTypes ?? []).map(normalizeName))) {
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    return counts;
  }
}
