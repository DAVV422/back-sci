/**
 * Categorías del inventario de equipamiento. Sirven para ordenar el inventario y el despacho;
 * junto con `emergencyTypes` y `generalUse` deciden qué equipo se sugiere en cada emergencia.
 */
export const EQUIPMENT_CATEGORIES = [
  'extincion',
  'rescate',
  'aph',
  'matpel',
  'comunicaciones',
  'epp',
  'logistica',
  'otro',
] as const;

export type EquipmentCategory = (typeof EQUIPMENT_CATEGORIES)[number];

export const EQUIPMENT_CATEGORY_LABELS: Record<EquipmentCategory, string> = {
  extincion: 'Extinción',
  rescate: 'Rescate',
  aph: 'Atención prehospitalaria',
  matpel: 'Materiales peligrosos',
  comunicaciones: 'Comunicaciones',
  epp: 'Protección personal (EPP)',
  logistica: 'Logística',
  otro: 'Otro',
};
