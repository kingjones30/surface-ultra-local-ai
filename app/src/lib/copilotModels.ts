/** `copilot --model auto` lets Copilot pick a model the plan offers. */
export const AUTO_MODEL = 'auto';

export interface ModelGroup {
  label: string;
  models: string[];
}

const FAMILIES: Record<string, string> = { claude: 'Claude', gpt: 'GPT', gemini: 'Gemini', mai: 'MAI', grok: 'Grok' };
const OTHER = 'Other';

/**
 * Groups Copilot model ids by the family before the first '-', in the order each family first appears. Ids from
 * families without a name here go in a last "Other" group. Auto is its own choice, so it is left out.
 */
export function groupCopilotModels(models: readonly string[]): ModelGroup[] {
  const groups: ModelGroup[] = [];
  const other: ModelGroup = { label: OTHER, models: [] };
  for (const id of models) {
    if (!id || id === AUTO_MODEL) continue;
    const label = FAMILIES[id.split('-')[0].toLowerCase()];
    let group = label ? groups.find((item) => item.label === label) : other;
    if (!group) {
      group = { label: label as string, models: [] };
      groups.push(group);
    }
    if (!group.models.includes(id)) group.models.push(id);
  }
  return other.models.length ? [...groups, other] : groups;
}
