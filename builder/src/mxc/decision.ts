/** How the loop starts one Copilot attempt. */
export type AgentLaunch = 'mxc' | 'unsandboxed' | 'refuse';

export const UNSUPPORTED_AGENT_SUMMARY =
  'MXC is not supported on this host. Pass --allow-unsandboxed to run the agent without a container.';

/**
 * Windows refused to create the container itself (MXC's CreateProcessSecurityEnvironment step). Copilot never
 * started, and every later attempt would hit the same refusal, so the loop stops instead of repeating it.
 */
export function sandboxStartRefused(text: string | undefined): boolean {
  return typeof text === 'string' && /CreateProcessSecurityEnvironment|process security environment/i.test(text);
}

export function sandboxStartSummary(detail: string): string {
  return 'Windows would not start the protected space Copilot works in, so no Copilot attempt could run. '
    + 'Nothing on this PC was changed. Update Super Ultra and try again; if it still fails, copy this Progress log '
    + `and send it to the Super Ultra team. Windows said: ${detail}`;
}

/**
 * MXC is used whenever this host can start one. The unsandboxed flag is only the
 * escape hatch for a host whose platform support check failed. Deterministic
 * steps do not consult this; they always run.
 */
export function decideAgentLaunch(supported: boolean, allowUnsandboxed: boolean): AgentLaunch {
  if (supported) return 'mxc';
  if (allowUnsandboxed) return 'unsandboxed';
  return 'refuse';
}
