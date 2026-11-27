import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, IsUUID, MaxLength } from 'class-validator';

/** `PATCH /emergency-type/:id`: corrige la escritura de un tipo. */
export class RenameEmergencyTypeDto {
  @ApiProperty({ example: 'Incendio forestal' })
  @IsString()
  @IsNotEmpty({ message: 'name: el nombre no puede estar vacío' })
  @MaxLength(50, { message: '$property: máximo $constraint1 caracteres' })
  name: string;
}

/** `POST /emergency-type/:id/merge`: pasa todo lo del tipo `:id` al tipo `intoId`. */
export class MergeEmergencyTypeDto {
  @ApiProperty({ description: 'Tipo que queda' })
  @IsUUID('all', { message: 'intoId: debe ser un id válido' })
  intoId: string;
}
