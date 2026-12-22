import { avatarHostOf } from "../../avatar-host.ts";

export function onVisit(mark: SVGSVGElement, visited: () => void): () => void {
  const host = avatarHostOf(mark);
  let touching = false;
  const stops = [
    listen(host, "pointerenter", ({ pointerType }) => {
      if (pointerType !== "touch") visited();
    }),
    listen(host, "pointerdown", ({ pointerType }) => {
      touching = pointerType === "touch";
    }),
    listen(host, "pointercancel", () => {
      touching = false;
    }),
    listen(host, "click", () => {
      if (touching) visited();
      touching = false;
    }),
  ];
  return () => stops.forEach((stop) => stop());
}

function listen<Type extends keyof GlobalEventHandlersEventMap>(host: GlobalEventHandlers, type: Type, heard: (event: GlobalEventHandlersEventMap[Type]) => void): () => void {
  host.addEventListener(type, heard);
  return () => host.removeEventListener(type, heard);
}
