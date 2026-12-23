import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min, ValidateNested } from 'class-validator';
import { AI_MAX_AUDIO_SECONDS, IMAGE_SETTING_DEFINITIONS as D } from './system-settings.service';

const range = (key: keyof typeof D) => ({
  message: `${D[key].label} debe ser un número entero entre ${D[key].min} y ${D[key].max}.`,
});

export class UpdateImageSettingsDto {
  @ApiProperty({ required: false, minimum: D.uploadLimitPerEmergency.min, maximum: D.uploadLimitPerEmergency.max, example: 50 })
  @IsOptional()
  @IsInt(range('uploadLimitPerEmergency'))
  @Min(D.uploadLimitPerEmergency.min, range('uploadLimitPerEmergency'))
  @Max(D.uploadLimitPerEmergency.max, range('uploadLimitPerEmergency'))
  uploadLimitPerEmergency?: number;

  @ApiProperty({ required: false, minimum: D.officialLimitPerEmergency.min, maximum: D.officialLimitPerEmergency.max, example: 10 })
  @IsOptional()
  @IsInt(range('officialLimitPerEmergency'))
  @Min(D.officialLimitPerEmergency.min, range('officialLimitPerEmergency'))
  @Max(D.officialLimitPerEmergency.max, range('officialLimitPerEmergency'))
  officialLimitPerEmergency?: number;

  @ApiProperty({ required: false, minimum: D.purgeAfterDays.min, maximum: D.purgeAfterDays.max, example: 15 })
  @IsOptional()
  @IsInt(range('purgeAfterDays'))
  @Min(D.purgeAfterDays.min, range('purgeAfterDays'))
  @Max(D.purgeAfterDays.max, range('purgeAfterDays'))
  purgeAfterDays?: number;

  @ApiProperty({ required: false, minimum: D.maxLongSidePx.min, maximum: D.maxLongSidePx.max, example: 2560 })
  @IsOptional()
  @IsInt(range('maxLongSidePx'))
  @Min(D.maxLongSidePx.min, range('maxLongSidePx'))
  @Max(D.maxLongSidePx.max, range('maxLongSidePx'))
  maxLongSidePx?: number;
}

export class UpdateAiSettingsDto {
  @ApiProperty({
    required: false,
    description: `Segundos. 0 = sin límite; si no, de ${AI_MAX_AUDIO_SECONDS.min} a ${AI_MAX_AUDIO_SECONDS.max}.`,
    example: AI_MAX_AUDIO_SECONDS.default,
  })
  @IsOptional()
  @IsInt({ message: 'El límite de análisis de notas de voz debe ser un número entero de segundos.' })
  @Min(0, { message: 'El límite de análisis de notas de voz no puede ser negativo.' })
  @Max(AI_MAX_AUDIO_SECONDS.max, { message: `El límite de análisis de notas de voz no puede pasar de ${AI_MAX_AUDIO_SECONDS.max} segundos.` })
  maxAudioSeconds?: number;
}

/** `PATCH /api/system-settings` (solo suadmin): cambia solo lo que se envía. */
export class UpdateSystemSettingsDto {
  @ApiProperty({ type: UpdateImageSettingsDto, required: false })
  @IsOptional()
  @ValidateNested()
  @Type(() => UpdateImageSettingsDto)
  images?: UpdateImageSettingsDto;

  @ApiProperty({ type: UpdateAiSettingsDto, required: false })
  @IsOptional()
  @ValidateNested()
  @Type(() => UpdateAiSettingsDto)
  ai?: UpdateAiSettingsDto;
}
