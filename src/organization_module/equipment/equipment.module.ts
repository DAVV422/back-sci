import { Module, forwardRef } from '@nestjs/common';
import { EquipmentController } from './controllers/equipment.controller';
import { EquipmentService } from './services/equipment.service';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EquipmentEntity } from './entities/equipment.entity';
import { UserModule } from '../../user/user.module';
import { EmergencyTypeModule } from '../emergency-type/emergency-type.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([EquipmentEntity]),
    forwardRef(() => UserModule),
    EmergencyTypeModule,
  ],
  controllers: [EquipmentController],
  providers: [EquipmentService],
  exports: [EquipmentService],
})
export class EquipmentModule {}
