import { VocabularyService } from './vocabulary.service';

describe('VocabularyService', () => {
  it('junta siglas, colores, cargos y centros de salud, sin vacíos ni repetidos', async () => {
    const charges = [
      { name: 'Comandante del Incidente', abbreviation: 'CI' },
      { name: 'Voluntario', abbreviation: null },
    ];
    const facilities = [{ name: 'Hospital Viedma ' }, { name: 'Hospital Viedma' }];
    const service = new VocabularyService({ find: async () => charges } as any, { find: async () => facilities } as any);
    const hints = await service.transcriptionHints();
    expect(hints).toEqual(expect.arrayContaining(['ACV', 'rojo', 'CI', 'Hospital Viedma', 'Voluntario']));
    expect(hints.every(Boolean)).toBe(true);
    expect(new Set(hints).size).toBe(hints.length);
    // Las siglas van antes que los nombres largos, por si el proveedor recorta.
    expect(hints.indexOf('CI')).toBeLessThan(hints.indexOf('Comandante del Incidente'));
  });
});
