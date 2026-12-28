// next/navigation の最小shim。ハッシュルーター（#/works/:id/...）に対応する。
import { useEffect, useState } from "react";

function hashPath(): string {
  const hash = window.location.hash.replace(/^#/, "");
  return hash.startsWith("/") ? hash : "/works";
}

export function usePathname(): string {
  const [path, setPath] = useState<string>(() =>
    typeof window === "undefined" ? "/works" : hashPath(),
  );
  useEffect(() => {
    const onChange = () => setPath(hashPath());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return path;
}

export function useSearchParams(): URLSearchParams {
  const [params, setParams] = useState<URLSearchParams>(() => new URLSearchParams());
  useEffect(() => {
    const read = () => {
      const hash = window.location.hash;
      const q = hash.indexOf("?");
      setParams(new URLSearchParams(q >= 0 ? hash.slice(q + 1) : ""));
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  return params;
}

export function useRouter() {
  return {
    push: (href: string) => {
      window.location.hash = href.startsWith("/") ? href : `/${href}`;
    },
    replace: (href: string) => {
      const url = new URL(window.location.href);
      url.hash = href.startsWith("/") ? href : `/${href}`;
      window.history.replaceState(null, "", url.toString());
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    },
    back: () => window.history.back(),
    forward: () => window.history.forward(),
    refresh: () => {
      window.dispatchEvent(new CustomEvent("novellm:refresh"));
    },
    prefetch: () => undefined,
  };
}

export function notFound(): never {
  throw new Error("notFound");
}

export function redirect(href: string): never {
  window.location.hash = href.startsWith("/") ? href : `/${href}`;
  throw new Error("redirect");
}
