export const AVATAR_HOST = { "data-avatar-host": "" } as const;

const BB_COMPOSER = "[data-promptbox-shell]";

export const avatarHostOf = (mark: SVGSVGElement): GlobalEventHandlers => mark.closest<HTMLElement>(`[data-avatar-host], ${BB_COMPOSER}`) ?? mark;
