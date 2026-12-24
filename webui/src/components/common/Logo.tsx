/*
 * SPDX-FileCopyrightText: 2020 Stalwart Labs LLC <hello@stalw.art>
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-SEL
 */

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useBrand } from '@/data/branding';

export function DefaultLogo() {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center gap-2 text-xl font-bold tracking-tight" aria-label={t('logo.mailnoraAlt', 'Mailnora Logo')}>
      <img src="logo.svg" alt="" className="h-7 w-7" />
      <span>Mailnora</span>
    </span>
  );
}

export default function Logo() {
  const { t } = useTranslation();
  const { brand, loading } = useBrand();
  const [failed, setFailed] = useState<string | null>(null);
  const logo = brand?.logo;

  if (logo && failed !== logo) {
    const alt = brand.displayName ?? t('logo.alt', 'Logo');
    const imgClass = 'h-7 w-auto max-w-[220px] object-contain';
    const onError = () => setFailed(logo);
    return brand.logoDark ? (
      <>
        <img src={logo} alt={alt} className={`${imgClass} dark:hidden`} onError={onError} />
        <img src={brand.logoDark} alt={alt} className={`${imgClass} hidden dark:block`} onError={onError} />
      </>
    ) : (
      <img src={logo} alt={alt} className={imgClass} onError={onError} />
    );
  }

  if (loading) {
    return <span className="block h-7 w-[140px]" aria-hidden="true" />;
  }

  if (brand?.displayName) {
    return (
      <span className="block max-w-[220px] truncate font-display text-xl font-bold leading-7 tracking-tight">
        {brand.displayName}
      </span>
    );
  }

  return <DefaultLogo />;
}
