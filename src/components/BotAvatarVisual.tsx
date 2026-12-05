import bot from "../assets/bots/pixel/bot.png";
import review from "../assets/bots/pixel/review.png";
import release from "../assets/bots/pixel/release.png";
import brief from "../assets/bots/pixel/brief.png";
import diagnose from "../assets/bots/pixel/diagnose.png";
import frostBraid from "../assets/bots/pixel/frost-braid.png";
import porcelainOperator from "../assets/bots/pixel/porcelain-operator.png";
import copperMechanic from "../assets/bots/pixel/copper-mechanic.png";
import stormPilot from "../assets/bots/pixel/storm-pilot.png";
import ochreStrategist from "../assets/bots/pixel/ochre-strategist.png";
import jadeSwordswoman from "../assets/bots/pixel/jade-swordswoman.png";
import cinnabarAlchemist from "../assets/bots/pixel/cinnabar-alchemist.png";
import inkTalismanist from "../assets/bots/pixel/ink-talismanist.png";
import bambooWanderer from "../assets/bots/pixel/bamboo-wanderer.png";
import stargazingDaoist from "../assets/bots/pixel/stargazing-daoist.png";
import compassNavigator from "../assets/bots/cartoon/compass-navigator.png";
import teapotWeatherkeeper from "../assets/bots/cartoon/teapot-weatherkeeper.png";
import filmProjectionist from "../assets/bots/cartoon/film-projectionist.png";
import avatarLabels from "../botAvatars.json";
import type { BotProfile } from "../botsClient";

type BotAvatarKey = keyof typeof avatarLabels;

const cartoonImages = {
  "compass-navigator": compassNavigator,
  "teapot-weatherkeeper": teapotWeatherkeeper,
  "film-projectionist": filmProjectionist,
};

const avatarImages: Record<BotAvatarKey, string> = {
  bot,
  review,
  release,
  brief,
  diagnose,
  "frost-braid": frostBraid,
  "porcelain-operator": porcelainOperator,
  "copper-mechanic": copperMechanic,
  "storm-pilot": stormPilot,
  "ochre-strategist": ochreStrategist,
  "jade-swordswoman": jadeSwordswoman,
  "cinnabar-alchemist": cinnabarAlchemist,
  "ink-talismanist": inkTalismanist,
  "bamboo-wanderer": bambooWanderer,
  "stargazing-daoist": stargazingDaoist,
  ...cartoonImages,
};

export const BOT_AVATAR_OPTIONS = (Object.keys(avatarLabels) as BotAvatarKey[])
  .map(value => ({ value, label: avatarLabels[value] }));

export function resolveAvatarKey(name?: string): BotAvatarKey {
  if (name && Object.prototype.hasOwnProperty.call(avatarLabels, name)) return name as BotAvatarKey;
  return "bot";
}

function AvatarImage({ avatar, size }: { avatar: BotAvatarKey; size: number }) {
  return <img className="bot-avatar-image" data-pixelated={!(avatar in cartoonImages) || undefined}
    src={avatarImages[avatar]} alt="" width={size} height={size} draggable={false} />;
}

export function BotGroupCluster({ members, size = 38 }: { members: Pick<BotProfile, "id" | "avatar">[]; size?: number }) {
  const shown = members.slice(0, 3);
  const extra = members.length - 3;
  const faceSize = Math.round(size * 0.54);
  if (shown.length === 0) {
    return (
      <span className="bot-avatar-cluster" aria-hidden="true" style={{ width: size, height: size }}>
        <span className="bot-cluster-cell"><AvatarImage avatar="review" size={faceSize} /></span>
        <span className="bot-cluster-cell"><AvatarImage avatar="release" size={faceSize} /></span>
        <span className="bot-cluster-cell"><AvatarImage avatar="bot" size={faceSize} /></span>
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
          <AvatarImage avatar={resolveAvatarKey(member.avatar)} size={faceSize} />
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
      <AvatarImage avatar={key} size={size} />
    </span>
  );
}
