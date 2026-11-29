// TTS IPC：音色列表、试听与批量合成

import { ipcMain } from 'electron';
import { getTtsVoices, previewVoice, batchSynthesize } from '../modules/tts';
import type { BatchTtsOptions } from '../modules/tts';
import { wrapOperation } from './operation';

/** 注册文字转语音通道 */
export function registerTtsHandlers(): void {
  ipcMain.handle('tts:getVoices', async () => {
    return getTtsVoices();
  });

  ipcMain.handle('tts:preview', async (_event, opts: { text: string; voice: string; rate: number }) => {
    return previewVoice(opts);
  });

  wrapOperation<Pick<BatchTtsOptions, 'files' | 'voice' | 'rate'>>(
    'tts:batchConvert',
    'tts',
    'tts',
    batchSynthesize,
    600000 // 10min 租期：批量合成耗时较长
  );
}
