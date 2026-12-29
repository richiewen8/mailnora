/*
 * SPDX-FileCopyrightText: 2020 Stalwart Labs LLC <hello@stalw.art>
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-SEL
 */

import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './en.json';
import zh from './zh.json';
import labels from './labels.json';

const preference = 'mailnora.locale';
const dictionary = new Map<string, string>(Object.entries(labels));
function language(locale = '') {
  let saved: string | null = null;
  try { saved = localStorage.getItem(preference); } catch { /* Use the account or browser locale. */ }
  if (saved === 'zh' || saved === 'en') return saved;
  return /^zh/i.test(locale) || /^zh/i.test(navigator.language) ? 'zh' : 'en';
}

export function toggleLanguage() {
  localStorage.setItem(preference, i18n.language === 'zh' ? 'en' : 'zh');
  window.location.reload();
}

export function labelFor(value: string) {
  return i18n.language === 'zh' && value ? dictionary.get(value) ?? value : value;
}

// Only touch presentation metadata in a fresh response. Schema identifiers and user data stay intact.
export function localizeSchema(value: unknown) {
  if (i18n.language !== 'zh' || !value || typeof value !== 'object') return;
  for (const [key,item] of Object.entries(value)) {
    if (typeof item === 'string' && ['label', 'title', 'subtitle', 'singularName', 'pluralName',
      'keyLabel', 'valueLabel', 'placeholder', 'description', 'explanation'].includes(key)) {
      (value as Record<string, unknown>)[key] = labelFor(item);
    } else if (typeof item === 'object') localizeSchema(item);
  }
}

const RTL_LANGUAGES = ['ar', 'he', 'fa', 'ur'];

i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    zh: { translation: { ...zh, login: { ...zh.login,
      title: '登录邮诺', prompt: '请输入邮箱账号', continue: '继续', sso: '统一登录',
      enterprise: '企业统一认证',
      ssoDenied: '登录未获授权。请联系管理员检查应用权限、邮箱验证和账号状态。',
      retryAuth: '登录未完成。请从工作台重试，或使用独立登录。',
      usernamePlaceholder: '请输入完整邮箱地址',
      ssoPrompt: '使用组织的统一身份登录', local: '独立登录', back: '返回登录选择',
      unavailable: '统一登录暂时不可用，请尝试独立登录。',
      notLinked: '统一登录未获授权，请联系管理员核对邮箱绑定。'
    } } },
  },
  lng: language(),
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
});

export function setLocale(locale: string) {
  const lang = language(locale);
  document.documentElement.lang = lang;
  i18n.changeLanguage(lang);
  const isRtl = RTL_LANGUAGES.includes(lang);
  document.documentElement.dir = isRtl ? 'rtl' : 'ltr';
}

document.documentElement.lang = language();

export default i18n;
