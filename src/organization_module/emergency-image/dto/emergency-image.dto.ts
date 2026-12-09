import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateIf } from 'class-validator';

const trimOrNull = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() || null : value);

/** Campos de texto que acompañan la subida (`multipart/form-data`, junto a `file`). */
export class UploadEmergencyImageDto {
  @ApiProperty({ required: false, maxLength: 300, example: 'Frente norte del incendio, 10:40' })
  @IsOptional()
  @Transform(trimOrNull)
  @IsString()
  @MaxLength(300, { message: 'caption: máximo $constraint1 caracteres' })
  caption?: string | null;

  @ApiProperty({ required: false, description: 'Id generado por el móvil: un reintento devuelve la imagen ya creada.' })
  @IsOptional()
  @IsUUID('all', { message: 'clientGeneratedId: debe ser un UUID' })
  clientGeneratedId?: string;
}

export class UpdateEmergencyImageDto {
  @ApiProperty({ required: true, nullable: true, maxLength: 300, description: 'Vacío o `null` la quita.' })
  @Transform(trimOrNull)
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(300, { message: 'caption: máximo $constraint1 caracteres' })
  caption: string | null;
}

/** La selección completa de oficiales: reemplaza a la anterior (`[]` desmarca todas). */
export class SetOfficialImagesDto {
  @ApiProperty({ type: [String], example: ['0b8c…'] })
  @IsArray({ message: 'imageIds: debe ser una lista' })
  @ArrayMaxSize(100, { message: 'imageIds: máximo $constraint1 imágenes' })
  @IsUUID('all', { each: true, message: 'imageIds: cada id debe ser un UUID' })
  imageIds: string[];
}

/** Límites propios de una emergencia (solo el suadmin). `null` vuelve a los del sistema. */
export class SetEmergencyImageLimitsDto {
  @ApiProperty({ required: false, nullable: true, minimum: 1, maximum: 500 })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt({ message: 'El máximo de imágenes por emergencia debe ser un número entero entre 1 y 500.' })
  @Min(1, { message: 'El máximo de imágenes por emergencia debe ser un número entero entre 1 y 500.' })
  @Max(500, { message: 'El máximo de imágenes por emergencia debe ser un número entero entre 1 y 500.' })
  uploadLimit?: number | null;

  @ApiProperty({ required: false, nullable: true, minimum: 1, maximum: 100 })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt({ message: 'El máximo de imágenes oficiales debe ser un número entero entre 1 y 100.' })
  @Min(1, { message: 'El máximo de imágenes oficiales debe ser un número entero entre 1 y 100.' })
  @Max(100, { message: 'El máximo de imágenes oficiales debe ser un número entero entre 1 y 100.' })
  officialLimit?: number | null;
}
