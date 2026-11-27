/** Los nueve departamentos de Bolivia (T1.3). El valor se guarda; la etiqueta se muestra. */
export enum Department {
  BENI = 'BENI',
  CHUQUISACA = 'CHUQUISACA',
  COCHABAMBA = 'COCHABAMBA',
  LA_PAZ = 'LA_PAZ',
  ORURO = 'ORURO',
  PANDO = 'PANDO',
  POTOSI = 'POTOSI',
  SANTA_CRUZ = 'SANTA_CRUZ',
  TARIJA = 'TARIJA',
}

export const DEPARTMENT_LABELS: Record<Department, string> = {
  [Department.BENI]: 'Beni',
  [Department.CHUQUISACA]: 'Chuquisaca',
  [Department.COCHABAMBA]: 'Cochabamba',
  [Department.LA_PAZ]: 'La Paz',
  [Department.ORURO]: 'Oruro',
  [Department.PANDO]: 'Pando',
  [Department.POTOSI]: 'Potosí',
  [Department.SANTA_CRUZ]: 'Santa Cruz',
  [Department.TARIJA]: 'Tarija',
};
