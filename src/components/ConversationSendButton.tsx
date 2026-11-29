import { ArrowElbowDownLeft } from "@phosphor-icons/react";
import "../styles/conversation-send-button.css";

interface Props {
  label: string;
  disabled: boolean;
  describedBy?: string;
}

export function ConversationSendButton({ label, disabled, describedBy }: Props) {
  return <button type="submit" className="conversation-send" aria-label={label} title={label} aria-describedby={describedBy} disabled={disabled}>
    <ArrowElbowDownLeft size={17} aria-hidden="true" />
  </button>;
}
