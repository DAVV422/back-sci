import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ActionController } from './controllers/action.controller';
import { ActionService } from './services/action.service';
import { ActionEntity } from './entities/action.entity';
import { AudioEntity } from './entities/audio.entity';
import { UserModule } from './../../user/user.module';
import { EmergencyModule } from './../../organization_module/emergency/emergency.module';
import { CommonModule } from '../../common/common.module';
import { AiModule } from '../../ai_module/ai.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([ActionEntity, AudioEntity]),
    forwardRef(() => UserModule),
    forwardRef(() => EmergencyModule),
    forwardRef(() => CommonModule),
    AiModule,
  ],
  controllers: [ActionController],
  providers: [ActionService],
  exports: [ActionService, TypeOrmModule],
})
export class ActionModule {}
