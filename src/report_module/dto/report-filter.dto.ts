import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsArray,
  IsEnum,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Department } from '../../organization_module/emergency/enums/department.enum';
import { EmergencyStatus } from '../../organization_module/emergency/enums/emergency-status.enum';

export const REPORT_GROUP_BY = ['day', 'week', 'month', 'year'] as const;
export type ReportGroupBy = (typeof REPORT_GROUP_BY)[number];

export const REPORT_FORMATS = ['json', 'csv'] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

const VALID_STATES = [
  EmergencyStatus.Pending,
  EmergencyStatus.Active,
  EmergencyStatus.Finished,
  EmergencyStatus.Canceled,
];

function toStateArray(value: unknown): EmergencyStatus[] | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const raw = Array.isArray(value) ? value : String(value).split(',');
  const cleaned = raw.map((s) => String(s).trim()).filter(Boolean) as EmergencyStatus[];
  return cleaned.length ? cleaned : undefined;
}

/**
 * Filtros comunes de todos los reportes (T3.1).
 * `from` y `to` son fechas de calendario (`YYYY-MM-DD`) en la zona horaria de la institución.
 */
export class ReportFilterDto {
  @ApiPropertyOptional({ example: '2026-11-01', description: 'Fecha inicial (YYYY-MM-DD, hora local de la institución)' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from: debe tener formato YYYY-MM-DD' })
  from?: string;

  @ApiPropertyOptional({ example: '2026-11-30', description: 'Fecha final (YYYY-MM-DD, hora local de la institución)' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to: debe tener formato YYYY-MM-DD' })
  to?: string;

  @ApiPropertyOptional({ enum: REPORT_GROUP_BY, default: 'day' })
  @IsOptional()
  @IsIn(REPORT_GROUP_BY, { message: 'groupBy: debe ser day, week, month o year' })
  groupBy?: ReportGroupBy;

  @ApiPropertyOptional({ description: 'UUID del tipo de emergencia del catálogo (T1.2)' })
  @IsOptional()
  @IsUUID('4', { message: 'typeId: debe ser un UUID válido' })
  typeId?: string;

  @ApiPropertyOptional({ enum: Department })
  @IsOptional()
  @IsEnum(Department, { message: 'department: departamento no válido' })
  department?: Department;

  @ApiPropertyOptional({ description: 'Municipio (búsqueda sin distinguir mayúsculas)' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  municipality?: string;

  @ApiPropertyOptional({ description: 'Estados incluidos (p,a,f,c)' })
  @IsOptional()
  @Transform(({ value }) => toStateArray(value))
  @IsArray()
  @IsIn(VALID_STATES, { each: true, message: 'states: cada estado debe ser p, a, f o c' })
  states?: EmergencyStatus[];

  @ApiPropertyOptional({ description: 'Filtrar por persona en los reportes de personal (T3.4)' })
  @IsOptional()
  @IsUUID('4', { message: 'userId: debe ser un UUID válido' })
  userId?: string;

  @ApiPropertyOptional({ description: 'Umbral de horas continuas para fatiga (T3.4, por defecto 12)' })
  @IsOptional()
  @Transform(({ value }) => (value === undefined || value === '' ? undefined : Number(value)))
  @IsNumber()
  @Min(1)
  @Max(168)
  hours?: number;

  @ApiPropertyOptional({ enum: REPORT_FORMATS, default: 'json' })
  @IsOptional()
  @IsIn(REPORT_FORMATS, { message: 'format: debe ser json o csv' })
  format?: ReportFormat;

  @ApiPropertyOptional({ description: 'Tabla a exportar cuando format=csv y el reporte tiene varias' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  table?: string;
}
