import { Module, forwardRef } from '@nestjs/common';
import { EmergencyController } from './controllers/emergency.controller';
import { InitialAssessmentController } from './controllers/initial-assessment.controller';
import { EmergencyService } from './services/emergency.service';
import { EmergencyStateMachine } from './services/emergency-state-machine';
import { InitialAssessmentService } from './services/initial-assessment.service';
import { EmergencyAccessService } from './services/emergency-access.service';
import { EmergencyEntity } from './entities/emergency.entity';
import { InitialAssessmentEntity } from './entities/initial-assessment.entity';
import { ActionEntity } from './../../incident_module/action/entities/action.entity';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EmergencyFinalReportService } from './services/emergency-report.service';
import { DataSinceService } from '../../report_module/services/data-since.service';
import { UserModule } from './../../user/user.module';
import { DataFireEntity } from './entities/dataFires.entity';
import { DataFireController } from './controllers/dataFire.controller';
import { DataFireService } from './services/dataFire.service';
import { AttendEntity } from '../attends/entities/attends.entity';
import { ChargeEntity } from '../../sci_module/charges/entities/charges.entity';
import { EmergencyStateChangeEntity } from './entities/emergency-state-change.entity';
import { EmergencyTypeModule } from '../emergency-type/emergency-type.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      EmergencyEntity,
      DataFireEntity,
      InitialAssessmentEntity,
      ActionEntity,
      AttendEntity,
      ChargeEntity,
      EmergencyStateChangeEntity,
    ]),
    forwardRef(() => UserModule),
    EmergencyTypeModule,
  ],
  controllers: [
    EmergencyController,
    DataFireController,
    InitialAssessmentController,
  ],
  providers: [
    EmergencyService,
    EmergencyStateMachine,
    DataFireService,
    InitialAssessmentService,
    EmergencyAccessService,
    EmergencyFinalReportService,
    // Corte de T1.7 para el cálculo de horas (sin estado: una instancia más no molesta).
    DataSinceService,
  ],
  exports: [
    TypeOrmModule,
    EmergencyService,
    DataFireService,
    EmergencyAccessService,
    InitialAssessmentService,
  ],
})
export class EmergencyModule {}
