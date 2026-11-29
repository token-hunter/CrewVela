import { Robot } from "@phosphor-icons/react";

import type { BotPresence } from "../bots";

interface AvatarDesign {
  tile: string;
  shell: string;
  visor: string;
  ink: string;
  silhouette: string;
  panel?: string;
  highlight: string;
  detail: string;
}

const designs: Record<string, AvatarDesign> = {
  "software-development": {
    tile: "#533137", shell: "#f5a691", visor: "#ffccb5", ink: "#4d282e",
    silhouette: "M18 33Q16 29 19 24L23 20Q26 18 28 22L31 24Q36 22 45 22H47L51 15Q53 11 57 14L61 17Q64 20 62 25L59 29Q65 35 65 46V52Q65 64 52 65H27Q15 65 15 52V43Q15 37 18 33Z",
    panel: "M23 40Q23 33 32 32H49Q57 32 58 41V47Q58 54 50 55H31Q23 54 23 47Z",
    highlight: "M23 25L26 27M54 17L58 20", detail: "M29 59H34M37 59H43",
  },
  "code-review": {
    tile: "#244841", shell: "#80d9c4", visor: "#c8f6de", ink: "#173c35",
    silhouette: "M13 44Q13 31 21 26L23 21Q26 16 31 20L35 23Q46 18 56 23Q64 27 65 37L68 45Q71 52 64 54L60 56Q57 64 47 64H30Q16 64 14 53Z",
    panel: "M24 42Q24 34 33 33H39Q46 27 53 31Q61 35 59 43Q58 51 50 53H32Q24 52 24 45Z",
    highlight: "M44 32Q57 28 59 39Q59 47 52 51", detail: "M23 52L27 57",
  },
  "bug-fix": {
    tile: "#503625", shell: "#f3b574", visor: "#ffdaa4", ink: "#502f20",
    silhouette: "M16 36Q14 25 22 20Q29 15 41 17L49 18L52 22L59 20Q65 21 65 29L63 36L65 46Q68 57 57 62L45 67H30Q17 66 15 54Z",
    panel: "M24 42Q24 34 34 33L47 32Q56 31 57 41V47Q58 54 49 56H34Q24 56 24 48Z",
    highlight: "M22 27L29 22M29 28L35 23", detail: "M53 59L57 56M57 57L60 54",
  },
  "software-testing": {
    tile: "#3d3558", shell: "#baaff0", visor: "#e6dafa", ink: "#2d2548",
    silhouette: "M26 23Q25 15 31 13Q38 11 41 18L42 22H47Q46 14 52 14Q58 14 58 22V26Q67 31 67 43V52Q66 65 53 65H28Q14 64 14 51V42Q14 29 26 23Z",
    highlight: "M31 17V20M53 18V21", detail: "M25 56H29M33 56H37",
  },
  "ci-diagnosis": {
    tile: "#253d58", shell: "#8bbdf4", visor: "#c7e7ff", ink: "#213751",
    silhouette: "M12 43L20 36Q20 26 29 22Q31 14 38 15Q44 15 46 21Q58 22 61 32L68 40Q72 45 68 51L62 53Q58 61 49 62H29Q21 62 18 55L12 52Q9 48 12 43Z",
    panel: "M24 44Q23 36 31 34H49Q57 34 58 42L56 47Q54 53 48 54H33Q27 54 25 49Z",
    highlight: "M34 22L37 19L41 22M16 46L19 44M65 45L63 43",
    detail: "M32 58H35M43 58H48",
  },
  "issue-triage": {
    tile: "#4b4025", shell: "#edcf79", visor: "#fff0ad", ink: "#40331e",
    silhouette: "M20 31L26 20Q30 12 36 18L40 23L46 20L49 16Q55 13 58 21L62 31Q68 35 67 46L63 55Q58 63 50 63H30Q19 63 16 54L13 47Q12 37 20 31Z",
    panel: "M23 39Q31 35 40 35Q50 35 57 39V45Q52 55 41 55Q29 54 23 46Z",
    highlight: "M26 28L31 21M51 21L56 27", detail: "M35 58H45",
  },
  "release-check": {
    tile: "#513248", shell: "#e8a6cd", visor: "#ffd5e7", ink: "#4a2b40",
    silhouette: "M20 46Q19 33 27 25L43 13Q48 9 53 14Q55 16 52 20L49 24Q57 25 60 33L63 42Q68 48 66 54Q64 58 58 58L52 63Q48 67 41 67H31Q19 67 17 58Q16 52 20 46Z",
    panel: "M25 42Q25 34 34 33L46 31Q55 31 57 40V47Q57 54 48 56H34Q25 56 25 48Z",
    highlight: "M35 26L47 17M56 53L62 50", detail: "M28 60H35",
  },
  "development-brief": {
    tile: "#374b35", shell: "#b1d39b", visor: "#def2bd", ink: "#2c4026",
    silhouette: "M11 43Q11 32 22 29Q26 23 35 23H47Q54 16 61 19Q66 21 64 29L62 34Q70 37 70 46V50Q68 59 55 60H26Q11 60 11 50Z",
    panel: "M20 43Q20 37 29 36H51Q60 36 61 43V46Q60 52 51 53H29Q21 52 20 47Z",
    highlight: "M53 29L60 23M21 33L27 31", detail: "M55 56H62",
  },
};

export function BotAvatar({ templateId, size = 24, pose = "idle", animate = false }: {
  templateId?: string; size?: number; pose?: BotPresence; animate?: boolean;
}) {
  const design = templateId && Object.prototype.hasOwnProperty.call(designs, templateId) ? designs[templateId] : null;
  if (!design) return <Robot size={size} aria-hidden="true" />;
  const { tile, shell, visor, ink, silhouette, panel, highlight, detail } = design;
  const isTestLight = templateId === "software-testing";
  const rightEyeY = pose === "waiting" ? 38 : templateId === "bug-fix" ? 42 : 41;
  const leftEyeY = pose === "waiting" ? 38 : templateId === "ci-diagnosis" ? 42 : 41;
  const eyeHeight = pose === "working" ? 2.7 : isTestLight ? 4.35 : templateId === "development-brief" ? 3.2 : 3.7;
  const eyes = pose === "done"
    ? <path d="M28 41Q32 35 36 41M45 41Q49 35 53 41" fill="none" stroke={tile} strokeWidth="3.5" strokeLinecap="round" />
    : pose === "blocked"
      ? <><path d="M28 39L34 41M46 41L52 39" stroke={tile} strokeWidth="2.6" strokeLinecap="round" />
        <circle cx="32" cy="44" r="2.5" fill={tile} /><circle cx="49" cy="44" r="2.5" fill={tile} /></>
      : <><ellipse cx="32" cy={leftEyeY} rx={pose === "waiting" ? 4.1 : 3.4} ry={eyeHeight} fill={tile} />
        <ellipse cx="49" cy={rightEyeY} rx={pose === "waiting" ? 4.1 : 3.4} ry={eyeHeight} fill={tile} /></>;
  const smile = pose === "done" ? "M38 47Q41 50 44 47" : pose === "waiting" ? "M40 48H42"
    : pose === "blocked" ? "M38 49Q41 46 44 49" : "M38 47Q41 48 44 47";

  return <svg className="bots-avatar" data-template={templateId} data-pose={pose} data-animate={animate}
    width={size} height={size} viewBox="0 0 80 80" aria-hidden="true" focusable="false">
    <rect x="3.5" y="3.5" width="73" height="73" rx="23" fill={tile} />
    <rect x="4" y="4" width="72" height="72" rx="22.5" fill="none" stroke={shell} strokeOpacity=".24" />
    <g className="bots-avatar-body">
      <path d={silhouette} fill="#101019" opacity=".33" transform="translate(0 2.4)" />
      <path d={silhouette} fill={shell} stroke={visor} strokeWidth=".55" strokeOpacity=".52" />
      {panel ? <path d={panel} fill={visor} opacity=".83" />
        : <rect x="22" y="31" width="37" height="23" rx="10.5" fill={visor} opacity=".78" />}
      <path d={highlight} stroke={visor} strokeWidth="2.9" strokeOpacity=".82" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      <path d={detail} stroke={ink} strokeWidth="1.95" strokeOpacity=".45" fill="none" strokeLinecap="round" />
      <g className="bots-avatar-eyes">{eyes}</g>
      <path d={smile} fill="none" stroke={tile} strokeWidth="1.6" strokeLinecap="round" opacity=".72" />
    </g>
    {pose === "waiting" && <><circle cx="62" cy="60" r="7.4" fill="#352614" /><circle cx="62" cy="60" r="4.35" fill="#f5bd64" /></>}
    {pose === "blocked" && <><circle cx="62" cy="60" r="7.2" fill="#481f29" /><path d="M62 56.5v4M62 63v.3" stroke="#ff97a7" strokeWidth="2.05" strokeLinecap="round" /></>}
    {pose === "done" && <><circle cx="62" cy="60" r="7.2" fill="#25483a" /><path d="m58.8 60 2 2.1 4.2-4.3" fill="none" stroke="#a6e4bd" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></>}
  </svg>;
}
