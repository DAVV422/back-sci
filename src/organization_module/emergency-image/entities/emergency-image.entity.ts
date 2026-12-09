import { Column, Entity, JoinColumn, ManyToOne, RelationId } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { EmergencyEntity } from '../../emergency/entities/emergency.entity';
import { UserEntity } from '../../../user/entities/user.entity';

export type EmergencyImageDeletedReason = 'user' | 'expired';

/**
 * Una foto de la emergencia (fase 8). El archivo ya está procesado (T8.2): WebP sin metadatos y su
 * miniatura, en `uploads/emergencies/<emergencyId>/`. Fecha de captura y coordenadas vienen del
 * EXIF original, si las traía. Las **oficiales** las elige el CI; las demás se borran a los N días
 * de cerrar la emergencia (`emergency.images_purge_at`).
 *
 * Borrar es lógico: `deletedAt` + `deletedReason` (y `isDeleted`, como el resto del sistema); los
 * archivos sí se borran.
 */
@Entity({ name: 'emergency_image' })
export class EmergencyImageEntity extends BaseEntity {
  @ManyToOne(() => EmergencyEntity, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'emergency_id' })
  emergency: EmergencyEntity;

  @RelationId((image: EmergencyImageEntity) => image.emergency)
  emergencyId: string;

  @Column({ name: 'file_name', type: 'varchar', length: 255 })
  fileName: string;

  @Column({ name: 'thumb_file_name', type: 'varchar', length: 255 })
  thumbFileName: string;

  @Column({ type: 'int' })
  width: number;

  @Column({ type: 'int' })
  height: number;

  /** Tamaño ya procesada. */
  @Column({ name: 'size_bytes', type: 'int' })
  sizeBytes: number;

  /** Lo que se subió (para estadísticas). */
  @Column({ name: 'original_size_bytes', type: 'int' })
  originalSizeBytes: number;

  /** jpeg, heic, png… (detectado por la firma, no por la extensión). */
  @Column({ name: 'original_format', type: 'varchar', length: 10 })
  originalFormat: string;

  @Column({ type: 'varchar', length: 300, nullable: true })
  caption?: string | null;

  @Column({ name: 'taken_at', type: 'timestamptz', nullable: true })
  takenAt?: Date | null;

  @Column({ type: 'double precision', nullable: true })
  latitude?: number | null;

  @Column({ type: 'double precision', nullable: true })
  longitude?: number | null;

  @ManyToOne(() => UserEntity, { nullable: false })
  @JoinColumn({ name: 'uploaded_by_id' })
  uploadedBy: UserEntity;

  @Column({ name: 'uploaded_at', type: 'timestamptz', default: () => 'now()' })
  uploadedAt: Date;

  @Column({ name: 'is_official', type: 'boolean', default: false })
  isOfficial: boolean;

  @ManyToOne(() => UserEntity, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'official_marked_by_id' })
  officialMarkedBy?: UserEntity | null;

  @Column({ name: 'official_marked_at', type: 'timestamptz', nullable: true })
  officialMarkedAt?: Date | null;

  @Column({ name: 'deleted_at', type: 'timestamptz', nullable: true })
  deletedAt?: Date | null;

  @Column({ name: 'deleted_reason', type: 'varchar', length: 20, nullable: true })
  deletedReason?: EmergencyImageDeletedReason | null;

  /** Reintentos del móvil sin duplicar (como en el lote de sincronización). */
  @Column({ name: 'client_generated_id', type: 'uuid', nullable: true, unique: true })
  clientGeneratedId?: string | null;
}
