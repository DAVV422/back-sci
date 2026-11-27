import { ApiProperty } from '@nestjs/swagger';
import { IsDateString, IsOptional } from 'class-validator';

export class ReleaseAttendDto {
  @ApiProperty({
    example: '2026-11-27T18:45:00.000Z',
    required: false,
    description:
      'Instante real de la liberación (ISO 8601). Sin valor, la hora del servidor. No puede ser anterior a la asignación ni estar en el futuro.',
  })
  @IsOptional()
  @IsDateString()
  releasedAt?: string;
}
