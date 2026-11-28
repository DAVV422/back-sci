import { ApiProperty } from '@nestjs/swagger';
import { IsDateString, IsNotEmpty, IsOptional, IsUUID } from 'class-validator';

export class UpdateAttendDto {
  @ApiProperty({
    example: 'df0647b9-1c9b-4ca6-b5b4-e05a9a62440e',
    type: String,
    description: 'ID del nuevo cargo SCI asignado al personal',
  })
  @IsNotEmpty()
  @IsUUID()
  chargeId: string;

  @ApiProperty({
    example: '2026-11-28T14:10:00.000Z',
    required: false,
    description:
      'Instante real del cambio de cargo (ISO 8601). Sin valor, la hora del servidor. El móvil lo envía siempre, porque sincroniza tarde. No puede ser anterior a la asignación ni estar en el futuro.',
  })
  @IsOptional()
  @IsDateString()
  changedAt?: string;
}
