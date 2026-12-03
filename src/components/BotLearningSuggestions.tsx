import { useEffect, useState } from "react";
import { BookmarkSimple, Sparkle } from "@phosphor-icons/react";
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
    void botsClient.suggestions(scope).then(value => { if (active) setItems(value ?? []); })
      .catch(reason => { if (active) setError(String(reason)); });
    return () => { active = false; };
  }, [scope]);

  if (!items.length && !error) return null;

  return (
    <fieldset className="bot-form bot-suggestions-fieldset">
      <legend>
        <Sparkle size={13} /> 从重复任务发现的建议
      </legend>
      {error && <p className="bot-alert-inline" role="alert">{error}</p>}
      {items.map(item => (
        <article className="bot-suggest-card bot-note" key={item.id}>
          <div className="bot-card-head">
            <strong>{item.title}</strong>
            <span className="bot-pill" data-tone="question">{item.bot} · {item.samples.length} 次成功执行</span>
          </div>
          <details className="bot-suggest-details">
            <summary>核对任务来源</summary>
            <div className="bot-suggest-samples">
              {item.samples.map(sample => (
                <div className="bot-suggest-sample" key={sample.location.roundId}>
                  <p>{sample.request}</p>
                  <button type="button" className="btn ghost" onClick={() => onSource(sample.location)}>查看回复</button>
                </div>
              ))}
            </div>
          </details>
          <div className="bot-card-actions">
            <button
              type="button"
              className="btn secondary"
              onClick={() => onMemory({
                title: item.title,
                body: `多次成功执行的任务：\n${item.samples.map(sample => "- " + sample.request).join("\n")}\n\n请核对后补充值得长期保留的约定。`,
                source: item.samples[0].location,
              })}
            >
              <BookmarkSimple size={14} /> 整理为记忆
            </button>
            <button type="button" className="btn primary" onClick={() => onSkill(item)}>
              <Sparkle size={14} /> 生成 Skill 草稿
            </button>
            <button
              type="button"
              className="btn ghost bot-push-right"
              onClick={() => {
                void botsClient.dismissSuggestion(scope, item.id)
                  .then(() => setItems(current => current.filter(other => other.id !== item.id)))
                  .catch(reason => setError(String(reason)));
              }}
            >
              忽略
            </button>
          </div>
        </article>
      ))}
    </fieldset>
  );
}
