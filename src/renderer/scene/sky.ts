import christmasUrl from '../assets/christmas.avif';
import duskUrl from '../assets/dusk.avif';
import type { SceneTheme } from './types';

const URLS: Record<SceneTheme, string> = { dusk: duskUrl, christmas: christmasUrl };

const GRADIENTS: Record<SceneTheme, string> = {
  dusk: 'linear-gradient(180deg, #232a38 0%, #33374a 20%, #42434f 38%, #58515a 55%, #705b53 73%, #976a49 91%, #a87444 100%)',
  christmas: 'linear-gradient(180deg, #0a1126 0%, #14244a 34%, #1f355d 50%, #35466f 64%, #6b6379 78%, #3a4a72 88%, #55699a 100%)',
};

/** Cheap gradient in the colours of the sky, for the instant before the canvas has something to show. */
export function skyGradient(theme: SceneTheme): string {
  return GRADIENTS[theme];
}

/** Full CSS `background` value for when WebGL2 is missing. */
export function skyBackground(theme: SceneTheme): string {
  return `url("${URLS[theme]}") center / cover no-repeat, ${GRADIENTS[theme]}`;
}

export async function loadSky(theme: SceneTheme): Promise<ImageBitmap> {
  // An <img> only needs img-src in the content security policy, fetch would need connect-src too.
  const img = new Image();
  img.src = URLS[theme];
  await img.decode();
  return createImageBitmap(img, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
}
