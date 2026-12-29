// SPDX-License-Identifier: AGPL-3.0-only
import { apiFetchJson } from '@/services/api';
import { escaped, clean } from './workspaceApi';
export async function shrink(file: File) {
  if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 5 * 1024 * 1024) throw Error();
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    for (let scale = Math.min(1, 320 / bitmap.width, 120 / bitmap.height); scale > 0; scale *= 0.75) {
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL('image/png');
      if (data.startsWith('data:image/png;base64,') && data.length < 94000) return data;
      if (canvas.width === 1 && canvas.height === 1) break;
    }
    throw Error();
  } finally {
    bitmap.close();
  }
}

export type Profile = { name: string; department: string; title: string; phone: string };
export type Policy = { enabled: boolean; template: string; logo: string };
export type Company = { settings: Policy; email: string; profile: Profile };
export const signatureApi = <T>(action: string, data: object = {}) =>
  apiFetchJson<T>('/api/signatures', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...data }),
    signal: AbortSignal.timeout(12000),
  });
export function renderSignature({ settings, email, profile }: Company) {
  const fields: Record<string, string> = { ...profile, email };
  const lines = settings.template.split(/\r?\n/).flatMap((line) => {
    const tokens = [...line.matchAll(/\{\{(name|department|title|phone|email)\}\}/g)];
    if (tokens.length && tokens.every((t) => !fields[t[1]]?.trim())) return [];
    const text = line.replace(/\{\{(name|department|title|phone|email)\}\}/g, (_, key: string) => fields[key] || '');
    const safe = escaped(text);
    return [line.trim() === '{{name}}' ? '<b>' + safe + '</b>' : safe];
  });
  return clean(
    lines.join('<br>') +
      (settings.logo ? '<br><img src="' + escaped(settings.logo).replaceAll('"', '&quot;') + '">' : ''),
  );
}
