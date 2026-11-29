/** How the loop starts one Copilot attempt. */
export type AgentLaunch = 'mxc' | 'unsandboxed' | 'refuse';

export const UNSUPPORTED_AGENT_SUMMARY =
  'MXC is not supported on this host. Pass --allow-unsandboxed to run the agent without a container.';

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
