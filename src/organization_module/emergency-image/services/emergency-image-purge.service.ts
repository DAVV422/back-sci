import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { EmergencyImageService } from './emergency-image.service';

/**
 * Borrado programado de las imágenes no oficiales vencidas (T8.4): todos los días a las 03:00 de
 * Bolivia y una pasada al iniciar la API (por si el servidor estuvo apagado a esa hora).
 */
@Injectable()
export class EmergencyImagePurgeService implements OnApplicationBootstrap {
  private readonly logger = new Logger('EmergencyImagePurgeService');
  private running: Promise<{ emergencies: number; images: number }> | null = null;

  constructor(private readonly images: EmergencyImageService) {}

  onApplicationBootstrap(): void {
    // Sin esperar: el arranque no se demora por el borrado.
    void this.run().catch(() => undefined);
  }

  @Cron('0 3 * * *', { name: 'emergency-images-purge', timeZone: 'America/La_Paz' })
  async daily(): Promise<void> {
    await this.run().catch(() => undefined);
  }

  /** Una sola pasada a la vez: si ya hay una en curso, se espera esa. */
  run(now = new Date()): Promise<{ emergencies: number; images: number }> {
    if (!this.running) {
      this.running = this.images
        .purgeExpired(now)
        .then(result => {
          if (result.images) this.logger.log(`Borrado por plazo: ${result.images} imágenes en ${result.emergencies} emergencias.`);
          return result;
        })
        .catch(error => {
          this.logger.error(`Borrado por plazo: ${(error as Error).message}`);
          throw error;
        })
        .finally(() => {
          this.running = null;
        });
    }
    return this.running;
  }
}
