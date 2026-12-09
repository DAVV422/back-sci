import { Global, Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SystemSettingEntity } from './system-setting.entity';
import { SystemSettingsController } from './system-settings.controller';
import { SystemSettingsService } from './system-settings.service';
import { UserModule } from '../../user/user.module';

/** Global: los parámetros los leen varios módulos (emergencia, imágenes, croquis). */
@Global()
@Module({
  // UserModule: el AuthGuard del controlador necesita UserService.
  imports: [TypeOrmModule.forFeature([SystemSettingEntity]), forwardRef(() => UserModule)],
  controllers: [SystemSettingsController],
  providers: [SystemSettingsService],
  exports: [SystemSettingsService],
})
export class SystemSettingsModule {}
