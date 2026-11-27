import { ApiProperty } from '@nestjs/swagger';
import { IsDateString, IsOptional } from 'class-validator';

/**
 * `PATCH /emergency/:id/arrival` (T1.4):
 * - sin `arrivedAt`: «Marcar arribo», con la hora del servidor;
 * - con un instante: corrección;
 * - `arrivedAt: null`: borra un arribo marcado por error.
 */
export class MarkArrivalDto {
  @ApiProperty({
    example: '2026-11-27T14:22:00.000Z',
    required: false,
    nullable: true,
    description:
      'Instante del primer arribo (ISO 8601). Sin valor, la hora del servidor; `null` lo borra. No puede ser anterior al inicio de la emergencia ni estar más de 5 minutos en el futuro.',
  })
  @IsOptional()
  @IsDateString({}, { message: 'arrivedAt: debe ser una fecha y hora ISO 8601' })
  arrivedAt?: string | null;
}
