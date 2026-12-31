import { assetThumbUrl as coreThumbUrl, assetUrl as coreAssetUrl } from '@imaginator/core';

// React Router handles Link and navigate. Browser requests and URLs from the
// unprefixed server need the same Vite base applied explicitly.
export function appUrl(path: string): string {
  return path.startsWith('/') && !path.startsWith('//') ? import.meta.env.BASE_URL + path.slice(1) : path;
}

export function eventsUrl(collection?: string): string {
  return appUrl('/api/events') + (collection ? `?collection=${encodeURIComponent(collection)}` : '');
}

export function assetUrl(id: string): string {
  return appUrl(coreAssetUrl(id));
}

export function assetThumbUrl(id: string): string {
  return appUrl(coreThumbUrl(id));
}
