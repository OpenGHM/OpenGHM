"use client";

import { useState } from "react";
import Image from "next/image";
import { safeImageSrc } from "@/lib/community/links";
import { FALLBACK_IMAGE } from "@/lib/home/format";
import type { FeedItem } from "@/lib/home/types";

/**
 * The picture an item's card gives an admin's own image: that image while it
 * loads, and the kind's own picture (`FALLBACK_IMAGE`) when there is none to
 * load: an address that is not safe, or one whose file is gone or fails. A card
 * never shows an empty panel.
 */
export function UpdateCardPicture({ item }: { item: Pick<FeedItem, "kind" | "title" | "image"> }) {
  const src = safeImageSrc(item.image?.url);
  const [failed, setFailed] = useState(false);

  // A load that failed before this component hydrated fires no `onError` any more: ask the element once it is there.
  const check = (el: HTMLImageElement | null) => {
    if (el && el.complete && el.naturalWidth === 0) queueMicrotask(() => setFailed(true));
  };

  if (src && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- an editor's picture is shown as uploaded (CmsImage)
      <img
        ref={check}
        src={src}
        alt={item.image?.alt || item.title}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        className="absolute inset-0 size-full object-cover"
      />
    );
  }
  return (
    <Image
      src={FALLBACK_IMAGE[item.kind]}
      alt=""
      fill
      sizes="(min-width: 1360px) 440px, (min-width: 768px) 33vw, 100vw"
      className="object-cover"
    />
  );
}
