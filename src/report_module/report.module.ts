import { Module } from '@nestjs/common';
import { CommonModule } from '../common/common.module';
import { UserModule } from '../user/user.module';
import { CsvExportInterceptor } from './interceptors/csv-export.interceptor';
import { ReportController } from './report.controller';
import { DataSinceService } from './services/data-since.service';
import { EmergencyReportService } from './services/emergency-report.service';
import { PersonnelReportService } from './services/personnel-report.service';
import { ResourceReportService } from './services/resource-report.service';
import { VictimReportService } from './services/victim-report.service';

@Module({
  imports: [CommonModule, UserModule],
  controllers: [ReportController],
  providers: [
    DataSinceService,
    EmergencyReportService,
    VictimReportService,
    PersonnelReportService,
    ResourceReportService,
    CsvExportInterceptor,
  ],
  exports: [
    EmergencyReportService,
    VictimReportService,
    PersonnelReportService,
    ResourceReportService,
  ],
})
export class ReportModule {}
