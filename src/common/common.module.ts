import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuditLogEntity } from './entities/audit-log.entity';
import { AuditLogService } from './services/audit-log.service';
import { AuditLogSubscriber } from './subscribers/audit-log.subscriber';
import { SyncService } from './services/sync.service';
import { SyncController } from './controllers/sync.controller';

import { UserModule } from '../user/user.module';
import { EmergencyModule } from '../organization_module/emergency/emergency.module';
import { AttendsModule } from '../organization_module/attends/attends.module';
import { Form201Module } from '../incident_module/form-201/form-201.module';
import { Form207Module } from '../victim_registry_module/form-207/form-207.module';
import { VictimModule } from '../victim_registry_module/victim/victim.module';
import { RegistrationModule } from '../victim_registry_module/registration/registration.module';
import { ActionModule } from '../incident_module/action/action.module';
import { NotificationModule } from '../notification/notification.module';
import { InstitutionModule } from '../institution/institution.module';

import { ChargeEntity } from '../sci_module/charges/entities/charges.entity';
import { EmergencyTypeEntity } from '../organization_module/emergency-type/entities/emergency-type.entity';
import { HealthFacilityEntity } from '../victim_registry_module/health-facility/entities/health-facility.entity';
import { EquipmentEntity } from '../organization_module/equipment/entities/equipment.entity';
import { VehicleEntity } from '../organization_module/vehicle/entities/vehicle.entity';
import { ResourceEntity } from '../organization_module/resource/entities/resource.entity';
import { EmergencyEntity } from '../organization_module/emergency/entities/emergency.entity';
import { InitialAssessmentEntity } from '../organization_module/emergency/entities/initial-assessment.entity';
import { AttendEntity } from '../organization_module/attends/entities/attends.entity';
import { ActionEntity } from '../incident_module/action/entities/action.entity';
import { Form207Entity } from '../victim_registry_module/form-207/entities/form-207.entity';
import { RegistrationEntity } from '../victim_registry_module/registration/entities/registration.entity';

import { EmailService } from './services/email.service';
import { LocalStorageService } from './services/storage/local-storage.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      AuditLogEntity,
      ChargeEntity,
      EmergencyTypeEntity,
      HealthFacilityEntity,
      EquipmentEntity,
      VehicleEntity,
      ResourceEntity,
      EmergencyEntity,
      InitialAssessmentEntity,
      AttendEntity,
      ActionEntity,
      Form207Entity,
      RegistrationEntity,
    ]),
    forwardRef(() => UserModule),
    forwardRef(() => EmergencyModule),
    forwardRef(() => AttendsModule),
    forwardRef(() => Form201Module),
    forwardRef(() => Form207Module),
    forwardRef(() => VictimModule),
    forwardRef(() => RegistrationModule),
    forwardRef(() => ActionModule),
    forwardRef(() => NotificationModule),
    forwardRef(() => InstitutionModule),
  ],
  controllers: [SyncController],
  providers: [
    AuditLogService,
    AuditLogSubscriber,
    SyncService,
    EmailService,
    LocalStorageService,
    {
      provide: 'STORAGE_SERVICE',
      useClass: LocalStorageService,
    },
  ],
  exports: [
    AuditLogService,
    SyncService,
    EmailService,
    LocalStorageService,
    'STORAGE_SERVICE',
  ],
})
export class CommonModule {}
