import { createContext, useContext, type CSSProperties } from "react";
import { defaultBotAvatarTheme, type BotAvatarTheme, type BotPresence } from "../bots";
import enamel from "../assets/bot-avatars/enamel.webp";
import toolbox from "../assets/bot-avatars/toolbox.webp";
import nightLight from "../assets/bot-avatars/night-light.webp";
import pixel from "../assets/bot-avatars/pixel.webp";
import glaze from "../assets/bot-avatars/glaze.webp";
import embroidery from "../assets/bot-avatars/embroidery.webp";
import "../styles/bot-avatar.css";

export const BotAvatarThemeContext = createContext<BotAvatarTheme>(defaultBotAvatarTheme);
export const botConversationAvatarSize = 28;

// Atlas coordinates are measured on the 1536 × 1024 originals. The WebP files
// are exported at half size, with the same layout and aspect ratio.
const atlases = {
  enamel: {
    source: enamel, work: "bot-avatar-work-enamel", pace: 1350, tilt: 5, amplitude: 1.02,
    bounds: [[40, 176, 325, 278], [423, 141, 311, 313], [798, 209, 305, 245], [1172, 126, 312, 328],
      [29, 627, 348, 259], [422, 564, 309, 323], [792, 638, 320, 249], [1177, 598, 320, 291]],
  },
  toolbox: {
    source: toolbox, work: "bot-avatar-work-toolbox", pace: 1000, tilt: 4, amplitude: .85,
    bounds: [[34, 132, 343, 309], [416, 137, 318, 300], [789, 149, 332, 290], [1176, 119, 322, 322],
      [47, 570, 309, 357], [395, 623, 363, 290], [781, 573, 351, 344], [1157, 656, 359, 256]],
  },
  night_light: {
    source: nightLight, work: "bot-avatar-work-night-light", pace: 1420, tilt: 5, amplitude: .95,
    bounds: [[24, 186, 346, 272], [415, 128, 313, 331], [782, 149, 326, 310], [1162, 178, 335, 281],
      [37, 560, 335, 341], [417, 599, 331, 302], [799, 563, 297, 340], [1146, 622, 374, 281]],
  },
  pixel: {
    source: pixel, work: "bot-avatar-work-pixel", pace: 940, tilt: 3, amplitude: .95,
    bounds: [[74, 150, 278, 295], [416, 158, 335, 287], [809, 185, 290, 262], [1183, 141, 296, 308],
      [57, 570, 304, 322], [412, 632, 339, 271], [789, 614, 323, 277], [1168, 665, 317, 216]],
  },
  glaze: {
    source: glaze, work: "bot-avatar-work-glaze", pace: 1500, tilt: 4, amplitude: .95,
    bounds: [[48, 164, 327, 285], [436, 123, 288, 327], [772, 195, 332, 254], [1154, 143, 317, 305],
      [51, 574, 309, 316], [387, 645, 390, 239], [799, 567, 290, 323], [1149, 631, 336, 257]],
  },
  embroidery: {
    source: embroidery, work: "bot-avatar-work-embroidery", pace: 1350, tilt: 5, amplitude: .7,
    bounds: [[32, 142, 324, 319], [412, 130, 329, 331], [792, 155, 325, 306], [1166, 124, 328, 338],
      [33, 557, 326, 369], [411, 605, 335, 322], [793, 587, 324, 340], [1169, 617, 330, 310]],
  },
} as const;

const roleOrder: readonly string[] = [
  "software-development", "code-review", "bug-fix", "software-testing",
  "ci-diagnosis", "issue-triage", "release-check", "development-brief",
];
const motionWeights = [1, .74, 1.14, .88, 1.15, .96, 1, .76];
const stateMarks: Partial<Record<BotPresence, string>> = { waiting: "?", blocked: "!", done: "✓" };

export function BotAvatar({ templateId, size = 24, pose = "idle", animate = false, theme }: {
  templateId?: string;
  size?: number;
  pose?: BotPresence;
  animate?: boolean;
  theme?: BotAvatarTheme;
}) {
  const workspaceTheme = useContext(BotAvatarThemeContext);
  const activeTheme = theme ?? workspaceTheme;
  const atlas = atlases[activeTheme];
  // Custom bots also follow the workspace preference, using the first face.
  const index = Math.max(0, roleOrder.indexOf(templateId ?? ""));
  const [x, y, width, height] = atlas.bounds[index];
  const scale = size * .88 / Math.max(width, height);
  const left = (size - width * scale) / 2;
  const top = (size - height * scale) / 2;
  const weight = motionWeights[index];
  const mark = stateMarks[pose];
  const style = {
    "--bot-avatar-size": size + "px",
    "--bot-avatar-lift": Math.max(1, size * .09 * atlas.amplitude * weight) + "px",
    "--bot-avatar-tilt": (index % 2 ? 1 : -1) * atlas.tilt * weight + "deg",
    "--bot-avatar-work": atlas.work,
    "--bot-avatar-pace": atlas.pace * (index === 4 ? .78 : weight) + "ms",
    "--bot-avatar-idle-pace": 4500 + index * 287 + atlas.pace / 3 + "ms",
  } as CSSProperties;

  return <span className="bots-avatar" data-theme-id={activeTheme} data-template={templateId}
    data-pose={pose} data-animate={animate} style={style} aria-hidden="true">
    <span className="bots-avatar-body" style={{
      backgroundImage: `url("${atlas.source}")`,
      backgroundSize: `${1536 * scale}px ${1024 * scale}px`,
      backgroundPosition: `${left - x * scale}px ${top - y * scale}px`,
      clipPath: `inset(${Math.max(0, top - 1)}px ${Math.max(0, left - 1)}px)`,
    }} />
    {mark && <span className="bots-avatar-mark">{mark}</span>}
  </span>;
}
