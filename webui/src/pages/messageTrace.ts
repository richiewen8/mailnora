// SPDX-License-Identifier: AGPL-3.0-only
// These are observations from the stored message, never an authorization decision.
export function inspectMessage(source: string, host: string, sender: string, recipient: string) {
  const lines = source
    .split(/\r?\n\r?\n/, 1)[0]
    .replace(/\r?\n[ \t]+/g, ' ')
    .split(/\r?\n/);
  const fields = lines.map((line) => {
    const pos = line.indexOf(':');
    return [line.slice(0, pos).toLowerCase(), line.slice(pos + 1).trim()];
  });
  const all = (key: string) => fields.filter(([name]) => name === key).map(([, v]) => v);
  const hops = all('received');
  const top = fields.findIndex(([key]) => key === 'received');
  const localHop = hops[0]?.match(/\bby\s+([a-z0-9.-]+)\s+\(Mailnora SMTP\)\s+with\s+(ESMTPS?A?)\b/i);
  const local = localHop && localHop[1].toLowerCase() === host.toLowerCase();
  const next = top >= 0 ? fields[top + 1] : undefined;
  // Ignore forwarded/duplicate results and values inside comments and quoted strings.
  const ar = local && next?.[0] === 'authentication-results' ? next[1].split(';') : [];
  const service = ar.shift()?.trim().toLowerCase();
  const results = new Map<string, string[]>();
  if (service === host.toLowerCase() && all('authentication-results').length === 1) {
    for (const item of ar
      .join(';')
      .replace(/"(?:\\.|[^"\\])*"|\([^()]*\)/g, ' ')
      .split(';')) {
      const match = item
        .trim()
        .match(/^(dkim|spf|dmarc)\s*=\s*(pass|fail|none|neutral|softfail|policy|temperror|permerror)\b/i);
      if (match) {
        const key = match[1].toLowerCase();
        results.set(key, [...(results.get(key) ?? []), match[2].toLowerCase()]);
      }
    }
  }
  const signatures = all('dkim-signature').map((value) =>
    ['d', 's', 'a']
      .map((key) => value.match(new RegExp('(?:^|;)\\s*' + key + '\\s*=\\s*([a-z0-9._-]+)', 'i'))?.[1] || '—')
      .join(' · '),
  );
  const domain = (address: string) => address.split('@')[1]?.toLowerCase();
  const sameDomain = domain(sender) && domain(recipient) ? domain(sender) === domain(recipient) : undefined;
  return {
    results,
    signatures,
    hops,
    sameDomain,
    messageId: all('message-id')[0],
    delivered: all('delivered-to')[0],
    protocol: local ? localHop[2] : undefined,
    authHeaders: all('authentication-results'),
  };
}
