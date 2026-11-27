import { ValidationPipeOptions } from '@nestjs/common';
import { ClassConstructor, plainToInstance } from 'class-transformer';
import { validate, ValidationError } from 'class-validator';

/**
 * Opciones de validación de toda la API. Las usan el `ValidationPipe` global (`main.ts`) y el lote
 * de sincronización, que valida cada `payload` a mano: si divergieran, una operación offline pasaría
 * reglas distintas de la misma operación hecha por la web.
 */
export const VALIDATION_OPTIONS = {
  // Descarta las propiedades que el DTO no declara (antes se aceptaban y llegaban a la base).
  whitelist: true,
  transformOptions: {
    enableImplicitConversion: true,
  },
} as const satisfies ValidationPipeOptions;

/** Aplana los errores de class-validator (incluidos los anidados) a mensajes legibles. */
export function describeValidationErrors(errors: ValidationError[], prefix = ''): string[] {
  return errors.flatMap((error) => {
    const path = prefix ? `${prefix}.${error.property}` : error.property;
    const own = Object.values(error.constraints ?? {}).map((message) => `${path}: ${message}`);
    return [...own, ...describeValidationErrors(error.children ?? [], path)];
  });
}

/**
 * Convierte y valida un objeto plano contra un DTO con las mismas reglas que el `ValidationPipe`.
 * Devuelve la instancia ya limpia (sin propiedades no declaradas) o la lista de errores.
 */
export async function validateDto<T extends object>(
  dto: ClassConstructor<T>,
  plain: unknown,
): Promise<{ instance: T; errors: string[] }> {
  const instance = plainToInstance(dto, plain ?? {}, VALIDATION_OPTIONS.transformOptions);
  const errors = await validate(instance, { whitelist: VALIDATION_OPTIONS.whitelist });
  return { instance, errors: describeValidationErrors(errors) };
}
