export const AVATAR_HOST = { "data-avatar-host": "" } as const;

export const avatarHostOf = (mark: SVGSVGElement): GlobalEventHandlers => mark.closest<HTMLElement>("[data-avatar-host]") ?? mark;
