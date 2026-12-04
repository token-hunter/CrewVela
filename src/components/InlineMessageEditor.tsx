import { useEffect, useLayoutEffect, useRef, useState } from "react";
import "../styles/inline-msg-editor.css";

interface Props {
  initialText: string;
  placeholder?: string;
  ariaLabel?: string;
  cancelLabel?: string;
  sendLabel?: string;
  disabled?: boolean;
  maxLength?: number;
  className?: string;
  onCancel: () => void;
  onSubmit: (text: string) => void | Promise<void>;
}

export function InlineMessageEditor({
  initialText,
  placeholder,
  ariaLabel = "编辑消息",
  cancelLabel = "取消",
  sendLabel = "发送",
  disabled = false,
  maxLength = 12000,
  className = "",
  onCancel,
  onSubmit,
}: Props) {
  const [value, setValue] = useState(initialText);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    const end = el.value.length;
    el.setSelectionRange(end, end);
  }, []);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const nextHeight = Math.min(Math.max(el.scrollHeight, 44), 240);
    el.style.height = `${nextHeight}px`;
  }, [value]);

  const canSend = !disabled && Boolean(value.trim());

  const submit = () => {
    if (!canSend) return;
    void onSubmit(value);
  };

  return (
    <div className={`inline-msg-editor${className ? ` ${className}` : ""}`}>
      <textarea
        ref={textareaRef}
        rows={1}
        aria-label={ariaLabel}
        placeholder={placeholder}
        maxLength={maxLength}
        disabled={disabled}
        value={value}
        onChange={event => setValue(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
            return;
          }
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            submit();
          }
        }}
      />
      <div className="inline-msg-editor-actions">
        <button type="button" className="inline-msg-btn cancel" onClick={onCancel} disabled={disabled}>
          {cancelLabel}
        </button>
        <button type="button" className="inline-msg-btn send" onClick={submit} disabled={!canSend}>
          {sendLabel}
        </button>
      </div>
    </div>
  );
}
