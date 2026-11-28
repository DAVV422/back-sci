import { Column, Entity, JoinColumn, ManyToOne, OneToOne } from 'typeorm';
import { BaseEntity } from '../../../common/entities/base.entity';
import { EmergencyEntity } from './emergency.entity';
import { UserEntity } from '../../../user/entities/user.entity';

@Entity({ name: 'initial_assessment' })
export class InitialAssessmentEntity extends BaseEntity {
  /**
   * Identificador offline único generado por el cliente móvil (T4.1).
   */
  @Column({ name: 'client_generated_id', type: 'uuid', nullable: true, unique: true })
  clientGeneratedId?: string | null;

  /**
   * Quién la registró o editó por última vez. El lote lo usa para avisar a esa persona cuando una
   * edición sin conexión pisa la suya (T4.1).
   */
  @ManyToOne(() => UserEntity, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'updated_by_id' })
  updatedBy?: UserEntity | null;

  @Column({
    name: 'hazard_type',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  hazard_type: string;

  @Column({
    name: 'nature_of_incident',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  nature_of_incident?: string;

  @Column({ name: 'threats', type: 'text', nullable: true })
  threats?: string;

  @Column({
    name: 'affected_area',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  affected_area?: string;

  @Column({ name: 'isolation', type: 'varchar', length: 100, nullable: true })
  isolation?: string;

  @Column({
    name: 'severity_level',
    type: 'varchar',
    length: 20,
    nullable: true,
  })
  severity_level?: string;

  @Column({
    name: 'affected_people_estimated',
    type: 'int',
    nullable: true,
  })
  affected_people_estimated?: number;

  @Column({ name: 'situation_description', type: 'text', nullable: true })
  situation_description?: string;

  @Column({
    name: 'weather_conditions',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  weather_conditions?: string;

  @OneToOne(() => EmergencyEntity, (emergency) => emergency.initialAssessment)
  emergency: EmergencyEntity;
}
