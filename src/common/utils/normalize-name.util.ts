/** Espacios simples y sin bordes: lo que se guarda como nombre visible. */
export function cleanName(name: string | null | undefined): string {
  return (name ?? '').trim().replace(/\s+/g, ' ');
}

/**
 * Clave de comparación de los catálogos que crecen solos (centros de salud, tipos de emergencia,
 * municipios): minúsculas, sin tildes y con espacios simples. «Incendio forestal » e «incendio
 * Forestal» son la misma clave.
 */
export function normalizeName(name: string | null | undefined): string {
  return cleanName(name)
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
}
