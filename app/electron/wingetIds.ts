export const WINGET_IDS = ['GitHub.CopilotApp', 'GitHub.Copilot', 'Git.Git', 'Python.Python.3.13'] as const;

export function wingetIdAllowed(id: unknown): id is (typeof WINGET_IDS)[number] {
  return typeof id === 'string' && (WINGET_IDS as readonly string[]).includes(id);
}
