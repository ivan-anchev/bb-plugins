import {
  experimental_ImageLightbox as ImageLightbox,
  experimental_PluginRpcCallError as RpcCallError,
  experimental_saveFile as saveFile,
  experimental_useRpcMutation,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { coordinatorContract as contract } from "../../../../../contract.ts";
import { attachmentUrl, isImage, opensInPanel, sizeText, type Attachment, type AttachmentId } from "../../../../../model/attachment.ts";
import type { CoordinatorId } from "../../../../../model/role.ts";
import { useEscapeToClose } from "../../../../ui/hold-escape.ts";
import type { CardPresence } from "../../../issue/hover-card/card-intent.ts";
import { capStyle } from "../../../issue/hover-card/hover-card.tsx";
import { useFollowingRowPlacement } from "../../../issue/hover-card/placement.ts";
import type { HoverCards } from "../../../issue/hover-card/use-hover-card.ts";

type Props = {
  coordinatorId: CoordinatorId;
  attachments: readonly Attachment[];
  whose: Whose;
  cards: HoverCards;
};

type Whose = "agent" | "verifier";

export function Attachments({ coordinatorId, attachments, whose, cards }: Props) {
  const images = attachments.filter(isImage);
  const files = attachments.filter((attachment) => !isImage(attachment));
  const lightbox = useLightbox(images);
  const panel = usePanelOpener(coordinatorId);
  const items = useRef(new Map<AttachmentId, HTMLLIElement>());
  if (attachments.length === 0) return null;
  const url = (attachment: Attachment) => attachmentUrl(coordinatorId, attachment.id);
  const carded = attachments.find((attachment) => cards.shown === cardKey(attachment)) ?? null;
  const item = (attachment: Attachment) => ({
    ...cards.trigger(cardKey(attachment)),
    ref: (element: HTMLLIElement | null) => void (element === null ? items.current.delete(attachment.id) : items.current.set(attachment.id, element)),
  });
  return (
    <div className="rmi-attachments">
      <ul className="rmi-strip" aria-label={`${OWNER[whose]} attachments`}>
        {images.map((attachment, i) => (
          <li key={attachment.id} {...item(attachment)}>
            <Thumb attachment={attachment} owner={OWNER[whose]} src={url(attachment)} onOpen={() => lightbox.open(i)} thumbRef={lightbox.thumbRef(attachment.id)} />
          </li>
        ))}
        {files.map((attachment) => (
          <li key={attachment.id} {...item(attachment)}>
            <Chip attachment={attachment} owner={OWNER[whose]} href={url(attachment)} onPress={() => (opensInPanel(attachment) ? void panel.open(attachment) : void saveFile({ fileName: attachment.name, url: url(attachment) }))} />
          </li>
        ))}
      </ul>
      {panel.failure !== null && (
        <p role="alert" className="rmi-round-note">
          {panel.failure}
        </p>
      )}
      {carded !== null && <AttachmentCard key={carded.id} attachment={carded} presence={cards.presence(cardKey(carded))} anchor={() => items.current.get(carded.id)} />}
      <ImageLightbox
        isOpen={lightbox.shown !== null}
        imageSrc={lightbox.shown === null ? null : url(lightbox.shown)}
        imageAlt={lightbox.shown?.about ?? ""}
        title={lightbox.shown?.about ?? ""}
        hasMultipleImages={images.length > 1}
        navigationStatus={lightbox.at === null || images.length === 1 ? undefined : `${lightbox.at + 1} of ${images.length}`}
        previousDisabled={lightbox.at === 0}
        nextDisabled={lightbox.at === images.length - 1}
        onPrevious={lightbox.previous}
        onNext={lightbox.next}
        onClose={lightbox.close}
      />
    </div>
  );
}

const cardKey = (attachment: Attachment): string => `attachment-${attachment.id}`;

const OWNER: Record<Whose, string> = { agent: "The agent's", verifier: "The verifier's" };

function Thumb({ attachment, owner, src, onOpen, thumbRef }: { attachment: Attachment; owner: string; src: string; onOpen: () => void; thumbRef: (element: HTMLButtonElement | null) => void }) {
  return (
    <button ref={thumbRef} type="button" className="rmi-thumb" aria-label={`${owner} ${attachment.name}: ${attachment.about}`} onClick={onOpen}>
      <img src={src} alt="" width={48} height={32} loading="lazy" />
    </button>
  );
}

function Chip({ attachment, owner, href, onPress }: { attachment: Attachment; owner: string; href: string; onPress: () => void }) {
  return (
    <a
      href={href}
      className="rmi-chip"
      aria-label={`${owner} ${attachment.name}, ${sizeText(attachment.size)}: ${attachment.about}`}
      onClick={(event) => {
        event.preventDefault();
        onPress();
      }}
    >
      <span>{attachment.name}</span>
    </a>
  );
}

function usePanelOpener(coordinatorId: CoordinatorId) {
  const write = experimental_useRpcMutation({ contract, method: "openAttachment" });
  const navigate = useBbNavigate();
  const [failure, setFailure] = useState<string | null>(null);
  return {
    failure,
    async open(attachment: Attachment) {
      setFailure(null);
      try {
        const target = await write.mutate({ coordinatorId, id: attachment.id });
        if (!navigate.experimental_openFilePreview({ target: { kind: "thread-storage", ...target }, location: null })) setFailure(`bb couldn't open ${attachment.name} in its panel here.`);
      } catch (error) {
        setFailure(`Could not open ${attachment.name}: ${RpcCallError.from(error).message}`);
      }
    },
  };
}

function useLightbox(images: readonly Attachment[]) {
  const [at, setAt] = useState<number | null>(null);
  const thumbs = useRef(new Map<AttachmentId, HTMLButtonElement>());
  const returning = useRef<AttachmentId | null>(null);
  useEffect(() => {
    if (at !== null || returning.current === null) return;
    thumbs.current.get(returning.current)?.focus();
    returning.current = null;
  }, [at]);
  return {
    at,
    shown: at === null ? null : (images[at] ?? null),
    open: setAt,
    previous: () => setAt((now) => (now === null ? null : Math.max(0, now - 1))),
    next: () => setAt((now) => (now === null ? null : Math.min(images.length - 1, now + 1))),
    close: () => {
      returning.current = at === null ? null : (images[at]?.id ?? null);
      setAt(null);
    },
    thumbRef: (id: AttachmentId) => (element: HTMLButtonElement | null) => void (element === null ? thumbs.current.delete(id) : thumbs.current.set(id, element)),
  };
}

function AttachmentCard({ attachment, presence, anchor }: { attachment: Attachment; presence: CardPresence; anchor: () => HTMLElement | undefined }) {
  useEffect(() => presence.mounted(), [presence]);
  useEscapeToClose(true, presence.close);
  const { ref, body, placement } = useFollowingRowPlacement(presence.close);
  useLayoutEffect(() => {
    const card = ref.current;
    const trigger = anchor();
    if (card === null || trigger === undefined || card.parentElement === null) return;
    card.style.left = `${Math.max(0, Math.min(trigger.offsetLeft, card.parentElement.clientWidth - card.offsetWidth))}px`;
  });
  return (
    <div ref={ref} className="rmi-card rmi-attachment-card" data-side={placement.side} style={capStyle(placement)} aria-hidden>
      <div ref={body} className="rmi-card-body rmi-attachment-card-body">
        <p className="rmi-attachment-about">{attachment.about}</p>
        {!isImage(attachment) && <p className="rmi-attachment-size">{sizeText(attachment.size)}</p>}
      </div>
    </div>
  );
}
