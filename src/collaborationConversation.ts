import type { AgentProfile, AgentRole, ConversationChatDispatch, ConversationMessage, ConversationMode, ConversationRound, ConversationStatus } from "./types";
import { hasMentionToken, replaceMentionToken } from "./multiAgentMention.ts";

export const CONVERSATION_STATUS: Record<ConversationStatus, string> = {
  queued: "已排队", running: "正在回复", waiting_approval: "等待工具授权", stopping: "正在停止",
  completed: "回复结束", failed: "失败", cancelled: "已取消", paused: "已暂停",
  unconfirmed: "结果未确认", needs_decision: "等待你补充",
};
export function conversationInputText(body: string): string {
  return body.replace(/^[ \t]*>.*$/gm, "");
}

export function conversationRoutingText(body: string): string {
  return conversationInputText(body).replace(/```[\s\S]*?(?:```|$)/g, "").replace(/`[^`]*`/g, "");
}

export const TEAM_ALL_MENTION = "@all";
const TEAM_ALL_TOKEN = /(^|[^\p{L}\p{N}_.@-])@all(?![\p{L}\p{N}_#-]|\.[\p{L}\p{N}])/iu;
const withoutTeamAllMention = (text: string) => text.replace(new RegExp(TEAM_ALL_TOKEN.source, "giu"), "$1");

export function hasTeamAllMention(body: string): boolean {
  return TEAM_ALL_TOKEN.test(conversationRoutingText(body));
}

export function conversationQuote(source: string, body: string): string {
  const limit = 4_000;
  const characters = Array.from(body.trim());
  const text = characters.slice(0, limit).join("") + (characters.length > limit ? "\n…" : "");
  return [source.replace(/\s+/g, " "), ...text.split(/\r?\n/)].map(line => `> ${line}`).join("\n");
}

/** Conservative routing: uncertain requests stay in chat; a plan still needs explicit execution approval. */
export function conversationRequestMode(body: string, selectedMode: ConversationMode = "discussion", mentionTokens: readonly string[] = []): ConversationMode {
  if (selectedMode === "execution_plan") return selectedMode;
  const text = conversationRoutingText(body);
  const request = withoutMentionTokens(text, mentionTokens).trim().replace(/^(?:@[^\s@]+\s+)+/u, "");
  // Negative instructions about execution take precedence over an imperative goal.
  const discussionOnly = /(?:^|[。！？!?；;\n，,])\s*(?:请)?(?:先|暂时)?(?:只|仅)(?:做|想)?(?:分析|讨论|评估|聊|听)|(?:不要|(?<!分)别|无需|不需要|暂不|先不|不准)\s*(?:开始|实际|直接)?\s*(?:开发|执行|动手|写(?:任何)?代码|动代码|修改(?:任何)?(?:代码|文件))|(?:^|[。！？!?；;\n，,])\s*不(?:写(?:任何)?代码|动代码|修改(?:任何)?(?:代码|文件))/u.test(text)
    || /\b(?:don't|do not|not yet|only discuss)\b/i.test(text);
  if (discussionOnly) return "discussion";
  if (/(?:不要|(?<!分)别|无需|不需要|暂不|先不|不准|只聊|讨论|聊聊|解释|如何|怎么|分析|评估|能否|是否|告诉我|是什么意思|示例)|\b(?:don't|do not|not yet|only discuss|explain|analy[sz]e|how to)\b/iu.test(text)) return "discussion";
  const engineering = /(?:分工|协作|合作|一起|共同|各自|分别|交叉审查|交叉评审)/u.test(request)
    && /(?:开发|实现|编写|构建|修复|完成).{0,30}(?:项目|功能|程序|系统|应用|游戏|工具|页面|任务|代码|bug)/iu.test(request);
  const teamEngineering = /\b(?:together|collaborate|split the work)\b/i.test(request)
    && /\b(?:build|implement|develop|fix)\b.{0,80}\b(?:project|feature|app|application|bug|code|page)\b/i.test(request);
  const explicitPlan = /^(?:请|帮我)?(?:调整|更新|重新生成)(?:正式)?分工(?:[：:，,\s]|$)/u.test(request)
    || /(?:^|[，。；,;\n])\s*(?:请|帮我)?(?:先)?(?:给(?:我)?|生成|制定|安排)(?:一下|个|一份)?(?:正式)?分工(?:[：:，,。！!；;\s]|$)/u.test(request);
  return engineering || teamEngineering || explicitPlan ? "execution_plan" : "discussion";
}
function withoutMentionTokens(body: string, mentionTokens: readonly string[]): string {
  return [...mentionTokens].sort((a, b) => b.length - a.length)
    .reduce((text, token) => replaceMentionToken(text, token, ""), body);
}

export function teamConversationSkill(body: string, mentionTokens: readonly string[] = []) {
  const request = withoutTeamAllMention(withoutMentionTokens(conversationInputText(body), mentionTokens)).trim();
  const match = /^[/$]([A-Za-z0-9][A-Za-z0-9_-]{0,63})(?=\s|$)/u.exec(request);
  if (!match) return undefined;
  return { name: match[1], arguments: request.slice(match[0].length).trim() };
}

export function teamSkillTrigger(body: string, cursor: number, mentionTokens: readonly string[] = []) {
  const match = /(?:^|\s)([/$])([A-Za-z0-9_-]{0,64})$/u.exec(body.slice(0, cursor));
  if (!match) return undefined;
  const start = cursor - match[1].length - match[2].length;
  if (withoutTeamAllMention(withoutMentionTokens(conversationInputText(body.slice(0, start)), mentionTokens)).trim()) return undefined;
  return { start, end: cursor + (body.slice(cursor).match(/^[A-Za-z0-9_-]*/u)?.[0].length ?? 0), query: match[2].toLowerCase() };
}

export function teamConversationRequest(body: string, mentionTokens: readonly string[] = []): "chat" | "read_only" | "plan" | "automatic" {
  const all = hasTeamAllMention(body);
  const text = conversationRoutingText(body);
  const request = withoutTeamAllMention(withoutMentionTokens(text, mentionTokens)).trim();
  const readOnlyOpening = /^(?:请|麻烦|帮我|本轮)?\s*(?:先\s*)?(?:只\s*|仅\s*)?(?:分析|调研|评估|解释|说明|讨论|复核|(?:独立|只读)?审查|看看|给我讲|告诉我|总结|只读)/u;
  if (readOnlyOpening.test(request)
    || /(?:^|[，。！？；,;\n])\s*(?:请|麻烦|帮我|本轮)?\s*(?:先\s*(?:只|仅)?|只|仅)\s*(?:分析|调研|评估|解释|说明|讨论|复核|审查|看看|总结|读)|(?:不要|(?<!分)别|先不|暂不|不允许|不需要)\s*(?:实际|直接|开始)?\s*(?:执行|动手|开发|改(?:动|写)?代码|修改|写入|写代码)|\b(?:read[ -]only|analy[sz]e|explain|how (?:to|do)|do not (?:execute|edit|change|write)|don't (?:execute|edit|change|write))\b/iu.test(request)) return "read_only";
  if (/(?:生成|列出|制定|安排|调整|更新)(?:一下|一份|个)?(?:正式)?分工|先(?:出|给(?:出|我)?|写|列出)(?:一份)?(?:方案|计划|分工)|(?:等|待)(?:我|用户|界面)?确认(?:后|再)(?:执行|开始|动手)|\b(?:plan only|wait for approval)\b/iu.test(request)) return all ? "read_only" : "plan";
  const coordinatedWork = /^(?:请|帮我|麻烦)?(?:让|请)?(?:团队|大家|你们|两位成员)?\s*(?:分工|协作|并行|分别|共同)(?:来)?\s*(?:开发|实现|修复|完成|处理|交付|执行)/u;
  if (/^(?:(?:请|麻烦|帮我|可以|你们|大家|团队|直接|马上|先|一起|分工|协作)[，,：:\s]*)*(?:(?:把|将|给)[^。！？?\n]{0,80}?)?(?:修复|修掉|修好|修一下|修改|改成|做成|做一个|做个|做一套|处理一下|加上|加个|增加|新增|添加|实现|开发|编写|写入|写一个|构建|创建|新建|重构|优化|删除|移除|补齐|完成|执行)(?:[^。！？?\n]+|$)/u.test(request)
    || /^(?:请)?按(?:照)?(?:这个|上面(?:的)?|刚才(?:的)?|已经确认的)(?:方案|计划|建议|分工)?(?:来|先)?(?:执行|落实|做|动手)[。！!\s]*$/u.test(request)
    || /^(?:(?:please|let's|together)\s+)*(?:fix|implement|add|build|create|refactor|remove|update)\s+\S/iu.test(request)
    || coordinatedWork.test(request)
    || /\b(?:work together|collaborate|split the work)\b/i.test(request)) {
    if (/(?:怎么|如何|能否|是否|多久|什么|为什么|可不可以|能不能|\?|？)/u.test(request.split(/[。！!\n]/u, 1)[0])) return "read_only";
    if (all) return "read_only";
    const asksForTeam = request.split(/[，。！？；,;\n]/u).some(part => {
      if (/(?:无需|不用|不必|不要|不需要|别|先不).{0,12}(?:分工|协作|审查|评审|并行)|\b(?:don't|do not|no need to|without)\b/i.test(part)) return false;
      const clause = part.trim();
      return coordinatedWork.test(clause)
        || /^(?:前端和后端|前后端|各成员|两位成员)\s*(?:分工|分别|并行)(?:开发|实现|处理)/u.test(clause)
        || /(?:^|完成后|交付后|然后|再|最后)(?:请|进行|做|安排)?\s*(?:交叉|独立)(?:只读)?(?:审查|评审)/u.test(clause)
        || /(?:由|让|安排)(?:另(?:一|个)|其他).{0,12}(?:审查|评审)/u.test(clause)
        || /\b(?:work together|collaborate|split the work)\b|(?:^|\b(?:with|then|followed by)\s+)(?:an?\s+)?(?:independent review|cross.review)\b/iu.test(clause);
    });
    const rolesAssigned = mentionTokens.filter(token => hasMentionToken(text, token)).length > 1;
    if (asksForTeam || rolesAssigned) return "automatic";
  }
  return "chat";
}

export function redirectsTeamWork(request: string): boolean {
  return /^(?:请\s*)?(?:本轮|这一轮|刚才的任务|正在执行的任务)(?:的)?(?:改成|改为|调整为)[：:\s]*\S/u.test(conversationRoutingText(request).trim());
}
export function hasConversationPlanGoal(body: string, mentionTokens: readonly string[]): boolean {
  return /[\p{L}\p{N}]/u.test(withoutMentionTokens(conversationInputText(body), mentionTokens));
}
export function conversationRequestIntent(body: string): "chat" | "exchange" {
  const text = conversationRoutingText(body);
  if (/(?:不要|(?<!分)别|无需|不用|不必|不需要|先不).{0,8}(?:互聊|互相|讨论|交流|回应)|\b(?:don't|do not|no need to).{0,12}(?:discuss|debate|exchange)/iu.test(text)) return "chat";
  const group = text.split(/[。！？!?；;，,\n]/u).some(part => {
    const clause = part.trim().replace(/^(?:(?:请|帮我|麻烦|能否|能不能|可以|我想|希望|让|先)\s*)+/u, "");
    return /^(?:你们|大家|各位|全员|全体成员|团队成员|成员们)(?:(?:请|都|先|一起|共同|互相|彼此|来)\s*)*(?:聊|讨论|交流)(?![过了的])|^(?:(?:你们|大家|各位|全员|团队成员)(?:都|先|请)?)?(?:互相|彼此|相互)(?:聊|讨论|交流|回应|回复)|^(?:回复|回应)(?:一下)?(?:对方|另一位)/u.test(clause)
      || /^(?:(?:please|could|can|would|will)\s+)*(?:(?:everyone|team|you all|all of you)\s+(?:please\s+)?(?:discuss|debate|talk|exchange)\b|respond to each other\b|discuss (?:among|with) yourselves\b|exchange (?:ideas|views) with each other\b)/iu.test(clause);
  });
  const severalMentions = (text.match(/(?:^|\s)@[^\s@]+/gu)?.length ?? 0) >= 2;
  return group || (severalMentions && /(?:聊聊|聊一下|聊一聊|讨论|交流|互相回应)|\b(?:discuss|debate|talk about|exchange ideas|exchange views)\b/iu.test(text)) ? "exchange" : "chat";
}

/** A group greeting alone leaves the project responder in charge. */
export function conversationRequestsGroup(body: string): boolean {
  if (hasTeamAllMention(body) || conversationRequestIntent(body) === "exchange") return true;
  const text = conversationRoutingText(body);
  return text.split(/[。！？!?；;，,\n]/u).some(part => {
    const clause = part.trim().replace(/^(?:(?:请问|麻烦|请|希望|我想|我希望|现在|想|能否|能不能|可以|让|向)\s*)+/u, "");
    const address = /^(?:全体成员|全体|全员|所有成员|所有人|你们|大家|各位|每人|每个人|每位成员|每个成员|各自|分别)\s*/u;
    if (address.test(clause)) {
      const request = clause.replace(address, "").replace(/^(?:(?:都|也|先|来|各自|分别|独立|各|请)\s*)+/u, "");
      if (/^(?:回复|答复|回答|说说|说一下|怎么看|认为呢|觉得(?:呢|如何|怎么样)|有(?:什么|没有)(?:意见|建议|想法|看法)|给.{0,6}(?:意见|建议|看法|观点|反馈)|(?:发表|征求).{0,4}(?:意见|看法)|做.{0,3}自我介绍|介绍一下自己|表个态)/u.test(request)) return true;
    }
    if (/^(?:发给|发送给)(?:全体(?:成员)?|全员|所有人|大家)(?:$|\s)/u.test(clause)
      || /^(?:听听|听一下|听|征询|征求|收集)(?:一下)?(?:全体(?:成员)?|全员|所有人|每位成员|各位|大家)的?(?:意见|建议|看法|反馈|观点)/u.test(clause)) return true;
    return /^(?:(?:please|could|can|would|will|have|ask|let)\s+)*(?:everyone|everybody|each of you|all of you|each member)\s+(?:(?:please|to)\s+)?(?:reply|respond|answer|share|give|weigh in|introduce)\b|^(?:what do (?:you all|all of you) think|what does everyone think)\b|^(?:(?:i'd|i would|we would|we'd) like (?:to hear )?|let's hear |please share )(?:everyone's|everybody's|each member's)\s+(?:opinions?|thoughts|input|feedback|views?)\b/iu.test(clause);
  });
}

export function defaultConversationReplyMember(recipients: readonly AgentProfile[], preferredId?: string | null): AgentProfile | undefined {
  return recipients.find(member => member.id === preferredId)
    ?? recipients.find(member => member.role === "orchestrator") ?? recipients[0];
}
export const TASK_STATUS: Record<string, string> = {
  draft: "待安排", ready: "等待执行", blocked: "等待依赖", claimed: "已领取", running: "进行中",
  waiting_approval: "等待你处理", in_review: "等待交付审批", changes_requested: "需修改",
  done: "验收通过", failed: "失败", cancelled: "已取消",
};
export function latestConversationRound(rounds: ConversationRound[]): ConversationRound | undefined {
  return rounds.reduce<ConversationRound | undefined>((latest, item) => !latest || item.createdAt >= latest.createdAt ? item : latest, undefined);
}
export function conversationIsActive(round?: ConversationRound): boolean {
  return !!round && ["queued", "running", "waiting_approval", "stopping", "unconfirmed"].includes(round.status);
}
export function conversationMentionToken(agent: AgentProfile, agents: AgentProfile[]): string {
  const duplicate = agents.filter(item => item.name.toLocaleLowerCase() === agent.name.toLocaleLowerCase()).length > 1;
  const name = TEAM_ALL_TOKEN.test(`@${agent.name}`) ? JSON.stringify(agent.name) : agent.name;
  return `@${name}${duplicate ? `#${agent.id}` : ""}`;
}
/** Bind only enabled, current-project identities. Unknown @ targets must never become a team broadcast. */
export function conversationRecipients(
  body: string,
  selected: readonly string[],
  agents: AgentProfile[],
  projectId: string,
  preferredRecipient?: string,
): string[] {
  const enabled = agents.filter(agent => agent.enabled && agent.projectId === projectId);
  const all = hasTeamAllMention(body);
  let remaining = conversationRoutingText(body);
  const mentioned = new Set<string>();
  const tokens = enabled.map(agent => ({ agent, token: conversationMentionToken(agent, enabled) })).sort((a, b) => b.token.length - a.token.length);
  for (const { agent, token } of tokens) {
    if (!hasMentionToken(remaining, token)) continue;
    mentioned.add(agent.id);
    remaining = replaceMentionToken(remaining, token, "");
  }
  if (all) remaining = withoutTeamAllMention(remaining);
  const unknown = remaining.match(/(?:^|\s)(@[^\s@]+)/u)?.[1];
  if (unknown) throw new Error(`未找到明确的项目成员 ${unknown}，请从成员列表选择。`);
  if (!all && !mentioned.size && preferredRecipient && !selected.includes(preferredRecipient)) {
    throw new Error("当前收件成员不可用，请 @ 其他成员或恢复项目默认。");
  }
  const candidates = enabled.filter(agent => all ? selected.includes(agent.id) : mentioned.size
    ? mentioned.has(agent.id)
    : selected.includes(agent.id) && (!preferredRecipient || preferredRecipient === agent.id));
  if (!candidates.length) throw new Error("请选择至少一位项目成员。");
  return candidates.map(agent => agent.id);
}

export function conversationChatDispatch(body: string, recipients: readonly AgentProfile[], ruleAgentId?: string, defaultReplyAgentId?: string | null, keepParallel = false): {
  intent: "chat" | "exchange";
  chatDispatch?: ConversationChatDispatch;
} {
  if (hasTeamAllMention(body)) return { intent: "chat", chatDispatch: { kind: "parallel" } };
  const request = conversationRoutingText(body);
  const launch = /(?:启动|运行|重启|停止|关掉).{0,18}(?:项目|服务|程序|应用|游戏|成品)|(?:把|将).{0,12}(?:项目|服务|程序|应用|游戏).{0,8}(?:启动|运行|重启|停止|关掉)|(?:跑|运行|启动)起来|(?:打不开|访问不了|连不上).{0,12}(?:地址|网页|服务|页面)|(?:地址|网页|服务|页面).{0,12}(?:打不开|访问不了|连不上)|\b(?:start|run|restart|stop|launch)\s+(?:(?:this|the|my|our)\s+)?(?:project|server|app|application|game)\b/iu.test(request);
  const explanation = /(?:只|仅|先)\s*(?:分析|讨论|解释|说明)|(?:如何|怎么|怎样|何时|什么时候)\s*(?:启动|运行|重启|停止|执行|操作)|(?:不要|无需|先不|别)\s*(?:启动|运行|重启|执行|动手)|\b(?:how to|how do (?:i|we)|do not|don't)\b/iu.test(request);
  const review = /(?:审查|审阅|复审).{0,16}(?:代码|改动|提交|实现)|\breview\s+(?:(?:this|the|my|our)\s+)?(?:code|changes|commit|implementation)\b/iu.test(request);
  const operation = /(?:谁(?:能|来|可以)|请|帮我|麻烦|直接|马上|^\s*)(?:帮我|实际|先|去|直接|把|将|给我|你们|大家|每人|各自|分别|一起|\s)*(?:运行|执行|运行一下|跑一下|重跑|部署|发布|安装|提交|删除|写入|上传|修改|添加|启动|重启|停止)|\b(?:please\s+|can someone\s+)?(?:run|deploy|install|execute|restart|stop)\s+(?:the\s+)?(?:tests?|command|script|service|server|app|project)\b/iu.test(request.replace(/(?:^|\s)@[^\s@]+\s*/gu, " "));
  if (!ruleAgentId && (explanation || !(launch || operation || (review && !/(?:各自|每[人位]|分别|独立|everyone|each)/iu.test(request))))) {
    const intent = conversationRequestIntent(body);
    if (intent === "exchange" || recipients.length < 2) return { intent, chatDispatch: undefined };
    // Explicit mentions have already narrowed the roster, including duplicate-name tokens.
    if (keepParallel || /(?:^|\s)@/u.test(request) || conversationRequestsGroup(body)) return { intent, chatDispatch: { kind: "parallel" } };
    const responder = defaultConversationReplyMember(recipients, defaultReplyAgentId)!;
    return { intent, chatDispatch: { kind: "assigned", agentId: responder.id } };
  }
  const roles: AgentRole[] = launch ? ["integrator", "worker", "orchestrator", "reviewer"]
    : review ? ["reviewer", "worker", "integrator", "orchestrator"]
    : ["worker", "integrator", "orchestrator", "reviewer"];
  const owner = ruleAgentId
    ? recipients.find(agent => agent.id === ruleAgentId)
    : roles.map(role => recipients.find(agent => agent.role === role)).find(Boolean) ?? recipients[0];
  return { intent: "chat", chatDispatch: owner ? { kind: "assigned", agentId: owner.id } : undefined };
}
export function orderedConversationMessages(messages: ConversationMessage[], projectId: string): ConversationMessage[] {
  const unique = new Map<string, ConversationMessage>();
  for (const message of messages) {
    if (message.projectId !== projectId) continue;
    const previous = unique.get(message.id);
    if (!previous || message.updatedAt >= previous.updatedAt) unique.set(message.id, message);
  }
  return [...unique.values()].sort((a, b) => a.createdAt - b.createdAt);
}
