import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { ResourceEntity } from './resource.entity';

/**
 * Una devolución de equipo de un despacho (T1.5): cuántas unidades, cuándo y quién. Las devoluciones
 * pueden ser parciales y varias, por eso es tabla y no columna. La escribe `ResourceService.returnWithin`,
 * el único camino que suma a `resource.amount_returned`, en la misma transacción.
 */
@Entity({ name: 'resource_return' })
@Index('idx_resource_return_resource', ['resource', 'occurredAt'])
export class ResourceReturnEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => ResourceEntity, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'resource_id' })
  resource: ResourceEntity;

  @Column({ name: 'amount', type: 'int' })
  amount: number;

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId: string | null;

  @Column({ name: 'occurred_at', type: 'timestamptz', default: () => 'now()' })
  occurredAt: Date;

  /** `true` en el relleno: el total devuelto antes de esta tabla, con la hora de la última edición. */
  @Column({ name: 'is_approximate', type: 'boolean', default: false })
  isApproximate: boolean;
}
