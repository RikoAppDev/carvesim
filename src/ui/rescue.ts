import { fetchFile, fileUrl } from '../core/files';

const FONT = 'fonts/zjazd-sans.woff2';
const PICTURE = 'title.webp';

/** The browser asks only once for the typeface and the picture of the page. When the line broke then, they come later. */
export function rescueLooks(): void {
  document.fonts.load('600 20px "Zjazd Sans"').catch(async () => {
    const face = new FontFace('Zjazd Sans', await fetchFile(FONT, 1), { weight: '400 800', stretch: '75% 100%' });
    document.fonts.add(await face.load());
  }).catch(() => undefined);
  const picture = new Image();
  picture.onerror = async () => {
    const url = URL.createObjectURL(new Blob([await fetchFile(PICTURE, 1)], { type: 'image/webp' }));
    const el = document.getElementById('backdrop');
    if (el) el.style.backgroundImage = `url(${url})`;
  };
  picture.src = fileUrl(PICTURE);
}
