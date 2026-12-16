import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ChargeEntity } from '../../sci_module/charges/entities/charges.entity';
import { HealthFacilityEntity } from '../../victim_registry_module/health-facility/entities/health-facility.entity';
import { TRIAGE_COLORS } from '../schema/extraction.v1';

/** Siglas del manual que no son cargos, así que no están en la base. */
const SCI_TERMS = ['SCI', 'PC', 'Puesto de Comando', 'ACV', 'Área de Concentración de Víctimas', 'triage'];
const MAX_FACILITIES = 100;

/** Palabras que un modelo de voz general suele escribir mal: siglas, cargos y centros de salud. */
@Injectable()
export class VocabularyService {
  constructor(
    @InjectRepository(ChargeEntity) private readonly charges: Repository<ChargeEntity>,
    @InjectRepository(HealthFacilityEntity) private readonly facilities: Repository<HealthFacilityEntity>,
  ) {}

  /** De más a menos importante: un proveedor con límite de pistas recorta por el final. */
  async transcriptionHints(): Promise<string[]> {
    const [charges, facilities] = await Promise.all([
      this.charges.find({ where: { isDeleted: false }, order: { level: 'ASC', name: 'ASC' } }),
      this.facilities.find({ where: { isDeleted: false }, order: { createdAt: 'DESC' }, take: MAX_FACILITIES }),
    ]);
    const hints = [
      ...SCI_TERMS,
      ...TRIAGE_COLORS,
      ...charges.map(({ abbreviation }) => abbreviation),
      ...facilities.map(({ name }) => name),
      ...charges.map(({ name }) => name),
    ];
    return [...new Set(hints.map((hint) => hint?.trim()).filter(Boolean))];
  }
}
