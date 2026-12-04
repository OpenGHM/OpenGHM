"use client";

import Link from "next/link";
import { useSyncExternalStore, type ComponentProps } from "react";
import { catalogueReturnHref } from "@/lib/repository/catalogue-return";

const subscribe = () => () => {};

/**
 * A link to the Data Repository that returns to the catalogue as the person
 * left it. `/repository` on the server and the first render, the remembered
 * filters once mounted. It forwards its props, so it can be the child of
 * `<Button asChild>`.
 */
export function BackToCatalogueLink(props: Omit<ComponentProps<typeof Link>, "href">) {
  const href = useSyncExternalStore(subscribe, catalogueReturnHref, () => "/repository");
  return <Link {...props} href={href} />;
}
