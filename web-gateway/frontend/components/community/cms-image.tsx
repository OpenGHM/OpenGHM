"use client";

import { useCallback, useState, type ComponentProps, type Ref } from "react";
import { safeImageSrc } from "@/lib/community/links";

/**
 * An image an admin put in the Community CMS. Its address is whatever the
 * content holds: an `https://` address on any host, or `/api/community/files/<id>`
 * for an upload. `next/image` would need every host listed in next.config.ts
 * and would re-encode the bytes through `/_next/image`; an editor's picture is
 * shown as uploaded, so this is a plain `<img>`, the one place that is. It
 * draws nothing for an address that is not safe to load, and nothing for one
 * that fails to load (an upload deleted while a page still shows it, a host
 * that is gone): no broken-image icon and no empty box the size of the picture.
 */
export function CmsImage({
  src,
  alt,
  ref,
  onError,
  ...props
}: Omit<ComponentProps<"img">, "src" | "alt" | "ref"> & {
  src: string | null | undefined;
  alt?: string;
  ref?: Ref<HTMLImageElement>;
}) {
  const safe = safeImageSrc(src);
  const [failed, setFailed] = useState<string | null>(null);
  // A picture that failed before this hydrated has no error event left to see.
  const attach = useCallback(
    (img: HTMLImageElement | null) => {
      if (img && img.complete && img.naturalWidth === 0 && img.currentSrc) setFailed(safe);
      if (typeof ref === "function") ref(img);
      else if (ref) ref.current = img;
    },
    [ref, safe],
  );
  if (!safe || failed === safe) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- see the comment above
    <img
      ref={attach}
      src={safe}
      alt={alt ?? ""}
      loading="lazy"
      decoding="async"
      onError={(e) => {
        setFailed(safe);
        onError?.(e);
      }}
      {...props}
    />
  );
}
