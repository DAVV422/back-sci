import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { EmergencyEntity } from './emergency.entity';
import { EmergencyStatus } from '../enums/emergency-status.enum';

/**
 * Un cambio de estado de la emergencia: el alta (`from_state` nulo), la activación, el cierre, la
 * cancelación y las reaperturas.
 *
 * La escribe un trigger de la base sobre `emergency` (migración EmergencyStateChange), así queda el
 * registro venga el cambio de donde venga. Quién y por qué los fija el servicio en la transacción
 * (`setDbActor`). Solo lectura para la API: sin `updatedAt` ni borrado lógico.
 */
@Entity({ name: 'emergency_state_change' })
@Index('idx_emergency_state_change_emergency', ['emergency', 'occurredAt'])
@Index('idx_emergency_state_change_to', ['toState', 'occurredAt'])
export class EmergencyStateChangeEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => EmergencyEntity, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'emergency_id' })
  emergency: EmergencyEntity;

  /** Nulo en el alta. */
  @Column({ name: 'from_state', type: 'varchar', length: 1, nullable: true })
  fromState: EmergencyStatus | null;

  @Column({ name: 'to_state', type: 'varchar', length: 1 })
  toState: EmergencyStatus;

  /** Quién lo hizo, si se conoce (un cambio hecho a mano en la base queda sin usuario). */
  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId: string | null;

  /** Nombre de esa persona en ese momento. */
  @Column({ name: 'user_name', type: 'varchar', length: 201, nullable: true })
  userName: string | null;

  /** Motivo de la cancelación u otro. */
  @Column({ name: 'reason', type: 'varchar', length: 500, nullable: true })
  reason: string | null;

  /** `true` en las filas del relleno: la hora es la del alta o la última edición, no la del cambio. */
  @Column({ name: 'is_approximate', type: 'boolean', default: false })
  isApproximate: boolean;

  @Column({ name: 'occurred_at', type: 'timestamptz' })
  occurredAt: Date;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
