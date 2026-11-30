/**
 * GitHub and Copilot API hosts the CLI needs.
 *
 * Names come from GitHub's Copilot allowlist reference (authentication, user
 * management, telemetry, and the suggestion API) plus the plan-specific hosts
 * covered there by *.githubcopilot.com. The MXC 1.0 contract has no hostname
 * rule. Callers resolve these names to addresses when an attempt starts.
 */
export const COPILOT_EGRESS_HOSTS = [
  'github.com',
  'api.github.com',
  'github.githubassets.com',
  'avatars.githubusercontent.com',
  'collector.github.com',
  'copilot-telemetry.githubusercontent.com',
  'copilot-proxy.githubusercontent.com',
  'origin-tracker.githubusercontent.com',
  'default.exp-tas.com',
  'api.githubcopilot.com',
  'api.individual.githubcopilot.com',
  'api.business.githubcopilot.com',
  'api.enterprise.githubcopilot.com',
] as const;

export interface ResolvedEgress {
  cidrs: string[];
  /** Hostname to the addresses resolved for that name. The filter proxy dials these, not a later lookup. */
  pins: Record<string, string[]>;
  errors: string[];
}

/** Resolve A and AAAA records to /32 and /128 peers. One failed name does not drop the others. */
export async function resolveEgressCidrs(hosts: readonly string[] = COPILOT_EGRESS_HOSTS): Promise<ResolvedEgress> {
  const { lookup } = await import('node:dns/promises');
  const cidrs = new Set<string>();
  const pins: Record<string, string[]> = {};
  const errors: string[] = [];
  for (const host of hosts) {
    try {
      const records = await lookup(host, { all: true, verbatim: true });
      if (records.length === 0) {
        errors.push(`${host}: no addresses`);
        continue;
      }
      const addresses: string[] = [];
      for (const record of records) {
        addresses.push(record.address);
        cidrs.add(record.family === 6 ? `${record.address}/128` : `${record.address}/32`);
      }
      pins[host.toLowerCase()] = addresses;
    } catch (err) {
      errors.push(`${host}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { cidrs: [...cidrs], pins, errors };
}
