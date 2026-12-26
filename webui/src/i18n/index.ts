/*
 * SPDX-FileCopyrightText: 2020 Stalwart Labs LLC <hello@stalw.art>
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-SEL
 */

import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './en.json';

const RTL_LANGUAGES = ['ar', 'he', 'fa', 'ur'];

i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    zh: { translation: { login: {
      title: '登录邮诺', prompt: '请输入邮箱账号', continue: '继续', sso: '统一登录',
      ssoPrompt: '使用组织的统一身份登录', local: '独立登录', back: '返回登录选择',
      unavailable: '统一登录暂时不可用，请尝试独立登录。',
      notLinked: '统一登录未获授权，请联系管理员核对邮箱绑定。'
    } } },
  },
  lng: navigator.language?.split('-')[0] || 'en',
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
});

export function setLocale(locale: string) {
  const lang = locale.split('_')[0].split('-')[0];
  i18n.changeLanguage(lang);
  const isRtl = RTL_LANGUAGES.includes(lang);
  document.documentElement.dir = isRtl ? 'rtl' : 'ltr';
}

export default i18n;
