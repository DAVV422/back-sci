import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EmergencyImageEntity } from './entities/emergency-image.entity';
import { EmergencyEntity } from '../emergency/entities/emergency.entity';
import { EmergencyModule } from '../emergency/emergency.module';
import { ImagesModule } from '../../common/services/images/images.module';
import { CommonModule } from '../../common/common.module';
import { UserModule } from '../../user/user.module';
import { EmergencyImageService } from './services/emergency-image.service';
import { EmergencyImagePurgeService } from './services/emergency-image-purge.service';
import { EmergencyImageController } from './controllers/emergency-image.controller';

/**
 * Imágenes de la emergencia (fase 8): subida, selección oficial del CI y borrado por plazo.
 * `RealtimeService` llega del módulo global de notificaciones.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([EmergencyImageEntity, EmergencyEntity]),
    forwardRef(() => EmergencyModule),
    ImagesModule,
    forwardRef(() => CommonModule),
    forwardRef(() => UserModule),
  ],
  controllers: [EmergencyImageController],
  providers: [EmergencyImageService, EmergencyImagePurgeService],
  exports: [TypeOrmModule, EmergencyImageService],
})
export class EmergencyImageModule {}
