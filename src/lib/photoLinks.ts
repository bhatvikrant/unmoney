/**
 * Links to receipt photos. The server signs each for an hour (convex/lib/photoLinks.ts). The last one is kept
 * on the device even so: the service worker knows a photo by its path, not its signature, so an old link still
 * shows a photo seen before with no connection.
 */
import { useEffect, useMemo, useState } from "react";
import { useConvex } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { isTmpId } from "../../shared/ops";
import { linkWorks } from "./linkWorks";
import { useStore } from "./store";

/** The entry's photos as links the page can show; undefined while one is on its way. `refresh` asks again for any that ran out. */
export function usePhotoLinks(photoIds: Id<"_storage">[]): { urlOf: (id: string) => string | undefined; refresh: () => void } {
  const convex = useConvex();
  const { photoUrl, rememberPhotoUrls, resolveId, status } = useStore();
  const [asked, setAsked] = useState(0);
  // as text, so the effect runs when what is missing changes and not on every render
  const missing = useMemo(() => {
    void asked;
    return photoIds.filter((id) => !isTmpId(resolveId(id)) && !linkWorks(photoUrl(id))).map((id) => resolveId(id)).join(",");
  }, [photoIds, resolveId, photoUrl, asked]);
  useEffect(() => {
    if (!missing || !status.connected) return;
    let off = false;
    convex.action(api.files.links, { ids: missing.split(",") as Id<"_storage">[] })
      .then((got) => { if (!off) rememberPhotoUrls(got); })
      .catch(() => {}); // the connection went: asked again when it is back
    return () => { off = true; };
  }, [missing, status.connected, convex, rememberPhotoUrls]);
  const urlOf = (id: string) => {
    const url = photoUrl(id);
    return linkWorks(url) || !status.connected ? url : undefined;
  };
  return { urlOf, refresh: () => setAsked((n) => n + 1) };
}
