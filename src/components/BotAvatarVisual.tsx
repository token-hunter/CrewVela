import bot from "../assets/bots/pixel/bot.png";
import review from "../assets/bots/pixel/review.png";
import release from "../assets/bots/pixel/release.png";
import brief from "../assets/bots/pixel/brief.png";
import diagnose from "../assets/bots/pixel/diagnose.png";
import type { BotProfile } from "../botsClient";

export type BotAvatarKey = "bot" | "review" | "release" | "brief" | "diagnose";

export const BOT_AVATAR_META: Record<BotAvatarKey, { label: string; color: string; image: string }> = {
  bot: { label: "默认", color: "#b474f4", image: bot },
  review: { label: "审查", color: "#4699fe", image: review },
  release: { label: "发布", color: "#07b655", image: release },
  brief: { label: "简报", color: "#e5a50a", image: brief },
  diagnose: { label: "排查", color: "#f75d59", image: diagnose },
};

export function resolveAvatarKey(name?: string): BotAvatarKey {
  if (name && Object.prototype.hasOwnProperty.call(BOT_AVATAR_META, name)) return name as BotAvatarKey;
  return "bot";
}

function PixelAvatar({ avatar, size }: { avatar: BotAvatarKey; size: number }) {
  return <img className="bot-avatar-image" src={BOT_AVATAR_META[avatar].image} alt="" width={size} height={size} draggable={false} />;
}

export function BotGroupCluster({ members, size = 38 }: { members: Pick<BotProfile, "id" | "avatar">[]; size?: number }) {
  const shown = members.slice(0, 3);
  const extra = members.length - 3;
  const faceSize = Math.round(size * 0.54);
  if (shown.length === 0) {
    return (
      <span className="bot-avatar-cluster" aria-hidden="true" style={{ width: size, height: size }}>
        <span className="bot-cluster-cell"><PixelAvatar avatar="review" size={faceSize} /></span>
        <span className="bot-cluster-cell"><PixelAvatar avatar="release" size={faceSize} /></span>
        <span className="bot-cluster-cell"><PixelAvatar avatar="bot" size={faceSize} /></span>
      </span>
    );
  }
  if (shown.length === 1) {
    return <BotAvatar name={shown[0].avatar} size={size} />;
  }
  return (
    <span className="bot-avatar-cluster" aria-hidden="true" style={{ width: size, height: size }}>
      {shown.map((member, index) => (
        <span className="bot-cluster-cell" key={member.id ?? index}>
          <PixelAvatar avatar={resolveAvatarKey(member.avatar)} size={faceSize} />
        </span>
      ))}
      {extra > 0 && <span className="bot-cluster-count">+{extra}</span>}
    </span>
  );
}

export function BotAvatar({
  name = "bot",
  group = false,
  size = 34,
  members,
}: {
  name?: string;
  group?: boolean;
  size?: number;
  members?: Pick<BotProfile, "id" | "avatar">[];
}) {
  if (group) {
    return <BotGroupCluster members={members ?? []} size={size} />;
  }
  const key = resolveAvatarKey(name);
  return (
    <span aria-hidden="true" className="bot-avatar" data-avatar={key} style={{ width: size, height: size }}>
      <PixelAvatar avatar={key} size={size} />
    </span>
  );
}
