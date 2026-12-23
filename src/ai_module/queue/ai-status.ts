/** Etapas de una nota de voz, en orden. */
export type AiStage = 'transcribe' | 'extract';

export type AiJobStatus = 'pending' | 'running' | 'done' | 'failed';

/** `audio.ai_status`: lo que la bitácora muestra de cada nota. */
export type AudioAiStatus =
  | 'queued'
  | 'transcribing'
  | 'extracting'
  | 'awaiting_confirmation'
  | 'done'
  | 'failed'
  | 'skipped';

/** Por qué una nota no se analizó (`audio.ai_skip_reason`). */
export type AiSkipReason = 'too_long' | 'unknown_duration' | 'no_speech' | 'deleted';

export const RUNNING_STATUS: Readonly<Record<AiStage, AudioAiStatus>> = {
  transcribe: 'transcribing',
  extract: 'extracting',
};
