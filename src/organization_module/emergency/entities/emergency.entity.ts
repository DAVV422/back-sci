import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  OneToOne,
  Index,
} from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { UserEntity } from '../../../user/entities/user.entity';
import { Form201Entity } from '../../../incident_module/form-201/entities/form-201.entity';
import { AttendEntity } from '../../attends/entities/attends.entity';
import { ResourceEntity } from '../../resource/entities/resource.entity';
import { ActionEntity } from '../../../incident_module/action/entities/action.entity';
import { Form207Entity } from '../../../victim_registry_module/form-207/entities/form-207.entity';
import { EmergencyStatus } from '../enums/emergency-status.enum';
import { InitialAssessmentEntity } from './initial-assessment.entity';
import { DEFAULT_APP_TIMEZONE } from '../../../config/timezone';
import { Department } from '../enums/department.enum';
import type { EmergencyImageLimits } from '../../../common/system-settings/system-settings.service';

@Entity({ name: 'emergency' })
@Index('idx_emergency_occurred_at', ['occurredAt'])
@Index('idx_emergency_zone', ['department', 'municipality'])
export class EmergencyEntity extends BaseEntity {
  @Column({
    name: 'code',
    type: 'varchar',
    length: 20,
    unique: true,
    nullable: false,
  })
  code: string;

  /**
   * Identificador offline único generado por el cliente móvil (T4.1). Clave de idempotencia.
   */
  @Column({ name: 'client_generated_id', type: 'uuid', nullable: true, unique: true })
  clientGeneratedId?: string | null;

  /**
   * Instante en que la emergencia creada offline fue recibida por el lote en el servidor (T4.3).
   */
  @Column({ name: 'synced_at', type: 'timestamptz', nullable: true })
  syncedAt?: Date | null;

  @Column({ name: 'name', type: 'varchar', length: 100, nullable: false })
  name: string;

  @Column({
    name: 'location_description',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  location_description?: string;

  @Column({ name: 'date', type: 'varchar', nullable: false })
  date: Date;

  @Column({ name: 'hour', type: 'varchar', nullable: false })
  hour: string;

  /**
   * Instante (UTC) de el inicio de la emergencia, derivado de `date` + `hour` por un trigger de la base
   * (migración TimestampsWithTimeZone). Solo lectura: sirve para filtrar y ordenar por rango.
   */
  @Column({ name: 'occurred_at', type: 'timestamptz', nullable: true, insert: false, update: false })
  occurredAt?: Date | null;

  /** No es columna: lo agrega `EmergencyService.findAll` (víctimas distintas en sus F207). */
  victimsCount?: number;

  /**
   * Nombre visible del tipo, copiado del catálogo (`emergency_type`). Lo mantiene el servicio: al
   * registrar o editar se resuelve con `EmergencyTypeService.findOrCreate`, y la fusión y el
   * renombrado lo actualizan en bloque. Se conserva para el listado, la impresión y el móvil.
   */
  @Column({ name: 'type', type: 'varchar', length: 50, nullable: false })
  type: string;

  /** Tipo del catálogo: la fuente para los reportes por tipo (T1.2). */
  @Index('idx_emergency_type_id')
  @Column({ name: 'type_id', type: 'uuid', nullable: true })
  typeId?: string | null;

  /** Zona administrativa (T1.3): uno de los nueve departamentos. Opcional (decisión 38). */
  @Column({ name: 'department', type: 'varchar', length: 20, nullable: true })
  department?: Department | null;

  /** Texto libre; el autocompletado sugiere la forma ya usada. */
  @Column({ name: 'municipality', type: 'varchar', length: 100, nullable: true })
  municipality?: string | null;

  /** Texto libre, no depende del municipio (plan 11, decisión 8). */
  @Column({ name: 'district', type: 'varchar', length: 100, nullable: true })
  district?: string | null;

  /**
   * Cuándo llegó la primera unidad a la escena (T1.4). Explícito, no derivado: lo marca el CI o
   * manager+ con «Marcar arribo». Base del tiempo de respuesta.
   */
  @Column({ name: 'first_arrival_at', type: 'timestamptz', nullable: true })
  firstArrivalAt?: Date | null;

  @Column({
    name: 'coordinates',
    type: 'simple-array',
    nullable: true,
    comment: '[longitud, latitud] (orden GeoJSON)',
  })
  coordinates?: number[];

  @Column({
    name: 'coordinates_pc',
    type: 'simple-array',
    nullable: true,
    comment: '[longitud, latitud] (orden GeoJSON)',
  })
  coordinates_pc?: number[];

  @Column({
    name: 'coordinates_e',
    type: 'simple-array',
    nullable: true,
    comment: '[longitud, latitud] (orden GeoJSON)',
  })
  coordinates_e?: number[];

  @Column({ name: 'state', type: 'varchar', length: 1, default: 'p' })
  state: EmergencyStatus;

  @Column({ name: 'duration', type: 'varchar', length: 50, default: '' })
  duration: string;

  /**
   * Zona horaria IANA con la que se registró la emergencia (la de la institución en ese momento).
   * `date`/`hour` y todos los timestamps se guardan en UTC; esta zona se usa para mostrarlos y
   * agruparlos en reportes, aunque la configuración de la institución cambie después.
   */
  @Column({ name: 'timezone', type: 'varchar', length: 64, default: DEFAULT_APP_TIMEZONE })
  timezone: string;

  /** Imágenes que se pueden subir a esta emergencia (T8.3). `null` = el parámetro del sistema. Lo fija el suadmin. */
  @Column({ name: 'image_upload_limit', type: 'int', nullable: true })
  imageUploadLimit?: number | null;

  /** Imágenes oficiales permitidas. `null` = el parámetro del sistema. */
  @Column({ name: 'image_official_limit', type: 'int', nullable: true })
  imageOfficialLimit?: number | null;

  /** Cuándo se borran las imágenes no oficiales: al finalizar o cancelar, + N días (T8.4). */
  @Column({ name: 'images_purge_at', type: 'timestamptz', nullable: true })
  imagesPurgeAt?: Date | null;

  /** No es columna: lo agrega `EmergencyService.findOne` (límites vigentes de imágenes, T8.3). */
  imageLimits?: EmergencyImageLimits;

  @OneToOne(() => InitialAssessmentEntity, {
    nullable: true,
    onDelete: 'SET NULL',
  })
  @JoinColumn({ name: 'initial_assessment_id' })
  initialAssessment?: InitialAssessmentEntity;

  @OneToMany(() => Form201Entity, (form201) => form201.emergency, {
    nullable: true,
    onDelete: 'CASCADE',
  })
  form201?: Form201Entity[];

  @ManyToOne(() => UserEntity, (user) => user.emergencies, {
    nullable: true,
    onDelete: 'CASCADE',
  })
  user: UserEntity;

  @OneToMany(() => AttendEntity, (attend) => attend.emergency, {
    nullable: true,
    onDelete: 'CASCADE',
  })
  attends?: AttendEntity[];

  @OneToMany(() => ActionEntity, (action) => action.emergency)
  actions: ActionEntity[];

  @OneToMany(() => ResourceEntity, (resource) => resource.emergency)
  resources?: ResourceEntity[];

  @OneToMany(() => Form207Entity, (form207) => form207.emergency)
  form207: Form207Entity[];

  // @OneToMany(() => ImageEntity, image => image.emergency)
  // images: ImageEntity[];
}
