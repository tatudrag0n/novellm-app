import type { AnchorHTMLAttributes, ReactNode } from "react";

/** next/link の最小置換。内部パスはハッシュルーティングへ変換する。 */
export default function Link({
  href,
  children,
  prefetch: _prefetch,
  ...rest
}: { href: string; children?: ReactNode; prefetch?: boolean } & AnchorHTMLAttributes<HTMLAnchorElement>) {
  const target = href.startsWith("/") ? `#${href}` : href;
  return (
    <a href={target} {...rest}>
      {children}
    </a>
  );
}
