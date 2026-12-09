import { Logger, Module, OnApplicationBootstrap } from '@nestjs/common';
import { DeleteUploadedFileInterceptor, sweepStaleUploads } from './image-upload.options';
import { ImageProcessingService } from './image-processing.service';

/** Procesador de imágenes (T8.2): lo usan el croquis, la foto de perfil, el logo y las fotos de la emergencia. */
@Module({
  providers: [ImageProcessingService, DeleteUploadedFileInterceptor],
  exports: [ImageProcessingService, DeleteUploadedFileInterceptor],
})
export class ImagesModule implements OnApplicationBootstrap {
  private readonly logger = new Logger('ImagesModule');

  async onApplicationBootstrap(): Promise<void> {
    const removed = await sweepStaleUploads();
    if (removed) this.logger.log(`Se borraron ${removed} temporales de subidas interrumpidas.`);
  }
}
