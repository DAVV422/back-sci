import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EmergencyTypeEntity } from './entities/emergency-type.entity';
import { EmergencyTypeService } from './services/emergency-type.service';
import { EmergencyTypeController } from './controllers/emergency-type.controller';
import { UserModule } from '../../user/user.module';

@Module({
  // UserModule: lo necesita el AuthGuard del controlador.
  imports: [TypeOrmModule.forFeature([EmergencyTypeEntity]), forwardRef(() => UserModule)],
  controllers: [EmergencyTypeController],
  providers: [EmergencyTypeService],
  exports: [EmergencyTypeService],
})
export class EmergencyTypeModule {}
