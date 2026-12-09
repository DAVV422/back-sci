import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EmergencyImageEntity } from './entities/emergency-image.entity';

/** Imágenes de la emergencia (fase 8). */
@Module({
  imports: [TypeOrmModule.forFeature([EmergencyImageEntity])],
  exports: [TypeOrmModule],
})
export class EmergencyImageModule {}
