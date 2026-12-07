export function localThumbnail(value: unknown): string | null {
  return typeof value === 'string' && value.length <= 43800 &&
    /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/u.test(value) ? value : null;
}
