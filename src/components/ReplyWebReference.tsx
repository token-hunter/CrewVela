import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ArrowSquareOut } from "@phosphor-icons/react";
import { useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { RoundtableText } from "../roundtableText";

export function replyWebUrl(value: string): URL | undefined {
  if (!/^https?:\/\//i.test(value)) return;
  try {
    const url = new URL(value);
    if (url.hostname && !url.username && !url.password) return url;
  } catch { /* A malformed link stays plain text. */ }
}

export function ReplyWebReference({ t, url, kind, icon, children, onError }: {
  t: RoundtableText;
  url: URL;
  kind: string;
  icon: ReactNode;
  children: string;
  onError: (error: string) => void;
}) {
  const anchor = useRef<HTMLAnchorElement>(null);
  const timer = useRef<number>();
  const id = useId();
  const [position, setPosition] = useState<{ left: number; top: number; above: boolean }>();
  const clearTimer = () => window.clearTimeout(timer.current);
  const dismiss = () => { clearTimer(); setPosition(undefined); };
  const dismissSoon = () => {
    clearTimer();
    timer.current = window.setTimeout(() => setPosition(undefined), 140);
  };
  const show = () => {
    clearTimer();
    const rect = anchor.current?.getClientRects()[0];
    if (!rect) return;
    const above = rect.bottom + 60 > window.innerHeight;
    const maxLeft = window.innerWidth - Math.min(340, window.innerWidth - 16) - 8;
    setPosition({ left: Math.min(Math.max(8, rect.left), maxLeft), top: above ? rect.top - 5 : rect.bottom + 5, above });
  };
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    dismiss();
    event.preventDefault();
    if (!isTauri()) {
      window.open(url.href, "_blank", "noopener,noreferrer");
      return;
    }
    onError("");
    void openUrl(url.href).catch(reason => onError(`${t("打开链接失败")} · ${String(reason)}`));
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!position) return;
    const hide = () => {
      window.clearTimeout(timer.current);
      setPosition(undefined);
    };
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, [position]);

  return <>
    <a ref={anchor} className="roundtable-web-reference" data-reference-kind={kind} href={url.href}
      aria-describedby={position ? id : undefined} target="_blank" rel="noopener noreferrer"
      onPointerEnter={show} onPointerLeave={dismissSoon} onFocus={show} onBlur={dismissSoon}
      onClick={open} onAuxClick={event => { if (event.button === 1) open(event); }}
      onKeyDown={event => {
        if (event.key !== "Escape" || !position) return;
        event.stopPropagation();
        dismiss();
      }}>{icon}{children || url.hostname}</a>
    {position && createPortal(<div className="roundtable-web-card" data-above={position.above}
      style={{ left: position.left, top: position.top }} onPointerEnter={clearTimer} onPointerLeave={dismissSoon}>
      <span id={id} title={url.href}>{icon}<span>{url.host}</span></span>
      <a href={url.href} target="_blank" rel="noopener noreferrer" tabIndex={-1} onClick={open}
        onAuxClick={event => { if (event.button === 1) open(event); }}>
        {t("打开链接")}<ArrowSquareOut size={15} aria-hidden="true" />
      </a>
    </div>, document.body)}
  </>;
}
