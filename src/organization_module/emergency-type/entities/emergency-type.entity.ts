import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';

/**
 * Catálogo de tipos de emergencia (T1.2). Crece solo: cada tipo nuevo que se escribe al registrar
 * o editar una emergencia se agrega (`findOrCreate`), y «Incendio» e «incendio » son el mismo.
 * Un administrador corrige la escritura o fusiona duplicados. Es la base del reporte por tipo:
 * `emergency.type_id` apunta aquí y `emergency.type` conserva el nombre visible.
 */
@Entity({ name: 'emergency_type' })
@Index('uq_emergency_type_normalized', ['normalizedName'], { unique: true, where: 'NOT is_deleted' })
export class EmergencyTypeEntity extends BaseEntity {
  @Column({ name: 'name', type: 'varchar', length: 50 })
  name: string;

  /** Minúsculas, sin tildes y con espacios simples: clave de unicidad y de búsqueda. */
  @Column({ name: 'normalized_name', type: 'varchar', length: 50 })
  normalizedName: string;
}
