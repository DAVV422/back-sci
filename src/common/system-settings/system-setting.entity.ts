import { Column, Entity, JoinColumn, ManyToOne, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import { UserEntity } from '../../user/entities/user.entity';

/**
 * Parámetros del sistema que **solo el suadmin** lee y edita (clave → valor JSON). Una tabla
 * clave/valor y no columnas en `institution`: los edita otro rol y van a crecer (móvil, IA…).
 * Una clave sin fila usa su valor por defecto (`SYSTEM_SETTING_DEFAULTS`).
 */
@Entity({ name: 'system_setting' })
export class SystemSettingEntity {
  @PrimaryColumn({ type: 'varchar', length: 100 })
  key: string;

  @Column({ type: 'jsonb' })
  value: unknown;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  @ManyToOne(() => UserEntity, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'updated_by_id' })
  updatedBy?: UserEntity | null;
}
