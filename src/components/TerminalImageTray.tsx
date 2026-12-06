import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { XIcon } from "@phosphor-icons/react/dist/csr/X";
import { useTranslation } from "../useInterfaceLanguage";
import { Modal } from "./ui/Modal";

export interface TerminalImage {
  id: number;
  blob: Blob;
}

function TerminalImageThumbnail({ blob, index }: { blob: Blob; index: number }) {
  const t = useTranslation();
  const [url, setUrl] = useState("");
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const imageUrl = URL.createObjectURL(blob);
    setUrl(imageUrl);
    return () => URL.revokeObjectURL(imageUrl);
  }, [blob]);
  const label = t("预览第 {number} 张粘贴图片", { number: index });
  if (!url) return null;
  return (
    <>
      <button type="button" className="terminal-image-thumbnail" aria-label={label} onClick={() => setOpen(true)}>
        <img src={url} alt="" decoding="async" />
      </button>
      {open && createPortal(
        <Modal className="terminal-image-dialog" ariaLabel={label} closeOnOverlayClick onClose={() => setOpen(false)}>
          <button type="button" className="terminal-image-dialog-close" aria-label={t("关闭")} onClick={() => setOpen(false)}>
            <XIcon size={20} />
          </button>
          <img src={url} alt={label} />
        </Modal>, document.body,
      )}
    </>
  );
}

export function TerminalImageTray({ images }: { images: TerminalImage[] }) {
  const t = useTranslation();
  const label = t("已粘贴图片");
  return (
    <section className="terminal-image-tray" aria-label={label} onClick={event => event.stopPropagation()}>
      <div className="terminal-image-tray-title">{label}</div>
      <div className="terminal-image-thumbnails">
        {images.map((image, index) => <TerminalImageThumbnail key={image.id} blob={image.blob} index={index + 1} />)}
      </div>
    </section>
  );
}
