import { useEffect, useState } from "react";
import { botsClient, type BotMemory, type BotScope, type BotSuggestion } from "../botsClient";
import type { RoundtableMessageLocation } from "../roundtableModel";

export function BotLearningSuggestions({ scope, onMemory, onSkill, onSource }: {
  scope: BotScope;
  onMemory: (item: BotMemory) => void;
  onSkill: (suggestion: BotSuggestion) => void;
  onSource: (source: RoundtableMessageLocation) => void;
}) {
  const [items, setItems] = useState<BotSuggestion[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void botsClient.suggestions(scope).then(items => { if (active) setItems(items ?? []); })
      .catch(reason => { if (active) setError(String(reason)); });
    return () => { active = false; };
  }, [scope]);
  if (!items.length && !error) return null;
  return <fieldset className="bot-form"><legend>从重复任务发现的建议</legend>
    {error && <p role="alert">{error}</p>}
    {items.map(item => <article className="bot-note" key={item.id}>
      <strong>{item.title}</strong><p>{item.bot} · {item.samples.length} 次成功执行</p>
      <details><summary>核对任务来源</summary>
        {item.samples.map(sample => <div key={sample.location.roundId}>
          <p>{sample.request}</p>
          <button className="btn ghost" onClick={() => onSource(sample.location)}>查看回复</button>
        </div>)}
      </details>
      <button className="btn ghost" onClick={() => onMemory({
        title: item.title,
        body: `多次成功执行的任务：\n${item.samples.map(sample => "- " + sample.request).join("\n")}\n\n请核对后补充值得长期保留的约定。`,
        source: item.samples[0].location,
      })}>整理为记忆</button>
      <button className="btn ghost" onClick={() => onSkill(item)}>生成 Skill 草稿</button>
      <button className="btn ghost" onClick={() => {
        void botsClient.dismissSuggestion(scope, item.id).then(() => setItems(current => current.filter(other => other.id !== item.id)))
          .catch(reason => setError(String(reason)));
      }}>忽略</button>
    </article>)}
  </fieldset>;
}
