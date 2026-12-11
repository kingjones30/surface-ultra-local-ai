// The Copilot models the Build page offers, read from the installed Copilot CLI. Pure: nothing runs here.
import { validModelId } from './buildLaunch';

export interface CopilotModelList {
  ok: boolean;
  models: string[];
  error?: string;
}

/**
 * The model ids that `copilot help config` lists under its `model` setting, in the CLI's order. Other settings have
 * quoted lists too, so only the lines right after the `model` heading count. Ids that are not one safe token are
 * dropped, and each id is kept once.
 */
export function parseCopilotModels(helpText: string): string[] {
  const lines = helpText.split(/\r?\n/);
  const start = lines.findIndex((line) => /^\s*`model`:/.test(line));
  if (start < 0) return [];
  const models: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const item = /^\s*-\s*"([^"]*)"\s*$/.exec(line);
    if (!item) break;
    const id = validModelId(item[1]);
    if (id && !models.includes(id)) models.push(id);
  }
  return models;
}
