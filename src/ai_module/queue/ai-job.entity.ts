import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { AudioEntity } from '../../incident_module/action/entities/audio.entity';
import type { AiJobStatus, AiStage } from './ai-status';

/** Trabajo de la cola de IA (T5.3). Solo `AiJobService` lo modifica. */
@Entity({ name: 'ai_job' })
@Index('idx_ai_job_pick', ['status', 'runAfter'], { where: `"status" IN ('pending', 'running')` })
@Index('uq_ai_job_audio_stage', ['audio', 'stage'], { unique: true })
export class AiJobEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => AudioEntity, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'audio_id' })
  audio: AudioEntity;

  @Column({ type: 'varchar', length: 20 })
  stage: AiStage;

  @Column({ type: 'varchar', length: 20, default: 'pending' })
  status: AiJobStatus;

  @Column({ type: 'int', default: 0 })
  attempts: number;

  @Column({ name: 'max_attempts', type: 'int', default: 7 })
  maxAttempts: number;

  @Column({ name: 'run_after', type: 'timestamptz', default: () => 'now()' })
  runAfter: Date;

  @Column({ name: 'locked_at', type: 'timestamptz', nullable: true })
  lockedAt: Date | null;

  /** Cambia en cada toma: quien perdió el trabajo ya no puede cerrarlo. */
  @Column({ name: 'lock_token', type: 'uuid', nullable: true })
  lockToken: string | null;

  @Column({ name: 'last_error', type: 'text', nullable: true })
  lastError: string | null;

  @Column({ type: 'varchar', length: 50, nullable: true })
  provider: string | null;

  /** Consumo que informó el proveedor, para el control de costos. Un modelo local lo deja vacío. */
  @Column({ name: 'billed_seconds', type: 'numeric', precision: 10, scale: 2, nullable: true })
  billedSeconds: string | null;

  @Column({ name: 'input_tokens', type: 'int', nullable: true })
  inputTokens: number | null;

  @Column({ name: 'output_tokens', type: 'int', nullable: true })
  outputTokens: number | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'finished_at', type: 'timestamptz', nullable: true })
  finishedAt: Date | null;
}
