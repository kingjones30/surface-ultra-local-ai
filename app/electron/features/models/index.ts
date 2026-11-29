import type { IpcMain } from 'electron';
import type { Host } from '../../host';

export const prefixes = ['models', 'catalog', 'download'] as const;

export function register(ipc: IpcMain, ctx: Host) {
  ipc.handle('catalog', () => ctx.catalogRecipes());
  ipc.handle('catalog:meta', () => ctx.catalogMeta());
  ipc.handle('catalog:refresh', () => ctx.catalogRefresh());
  ipc.handle('models:state', () => ctx.modelsState());
  ipc.handle('models:download', (_event, recipeId: string) => ctx.modelsDownload(recipeId));
  ipc.handle('models:pause', (_event, recipeId: string, saveAs: string) => ctx.modelsPause(recipeId, saveAs));
  ipc.handle('models:cancel', (_event, recipeId: string, saveAs: string) => ctx.modelsCancel(recipeId, saveAs));
  ipc.handle('models:delete', (_event, recipeId: string) => ctx.modelsDelete(recipeId));
}
