import { useEffect, useRef, useState } from "react";
import { Store, type Agent, type State } from "../run/store";
import { Markdown } from "./Markdown";

/** The same colours as the lights: blue is out to the model, orange is working. */
export const tone = (a: Agent, dead: boolean): string => dead && a.state !== "Finished" ? "dead" : a.state === "Finished" ? "done"
  : a.state === "Failed" ? "dead" : a.doing.startsWith("asking") ? "call" : a.doing.startsWith("waiting") ? "wait" : "run";

export type Tab = "agents" | "journal" | "output";

export function Panel({ state, tab, setTab, close }: { state: State; tab: Tab; setTab: (t: Tab) => void; close: () => void }) {
  const list = useRef<HTMLOListElement>(null);
  const [copied, setCopied] = useState(false);
  const names = new Map(state.agents.map((a) => [a.pid, a.name]));
  useEffect(() => { if (list.current) list.current.scrollTop = list.current.scrollHeight; }, [state.entries.length, tab]);
  const tabs: [Tab, string, number | null][] = [["agents", "Agents", state.agents.length], ["journal", "Journal", state.entries.length], ["output", "Output", null]];
  return (
    <aside className="panel" aria-label="Run details">
      <div className="tabs" role="tablist">
        {tabs.map(([id, name, n]) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={id === "output" && state.answer ? "lit" : ""}>
            {name}{n ? <small>{n}</small> : null}
          </button>
        ))}
        <button className="shut" onClick={close} aria-label="Close panel">×</button>
      </div>

      {tab === "agents" && (
        <div className="body">
          <p className="lead">Each one is a separate process on the server.</p>
          <ul className="agents">
            {state.agents.map((a) => {
              const dead = state.phase === "stopped" && a.state !== "Finished";
              return (
                <li key={a.pid} className={tone(a, dead)}>
                  <i aria-hidden />
                  <div><b>{a.name}</b><span>{Store.doing(a, state.agents)}</span></div>
                  <code>{dead ? "killed" : a.os ? `pid ${a.os}` : a.state === "Finished" ? "exited" : "…"}</code>
                </li>
              );
            })}
          </ul>
          {!state.agents.length && <p className="empty">No agents yet.</p>}
        </div>
      )}

      {tab === "journal" && (
        <div className="body">
          <p className="lead">Every finished step, in the order it was saved. <em className="again">Reused</em> means it was read back after a crash, not done again.</p>
          <ol className="steps" ref={list}>
            {state.entries.map((e, i) => (
              <li key={e.id} className={e.reused ? "again" : ""}>
                <code>{String(i + 1).padStart(2, "0")}</code><b>{names.get(e.pid) ?? "Agent"}</b><span>{e.text}</span>
              </li>
            ))}
          </ol>
          {!state.entries.length && <p className="empty">Nothing saved yet.</p>}
        </div>
      )}

      {tab === "output" && (
        <div className="body">
          {state.answer ? (
            <>
              <Markdown text={state.answer} />
              <div className="after">
                <button onClick={() => void navigator.clipboard.writeText(state.answer!).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>
                  {copied ? "Copied" : "Copy text"}</button>
                {state.files.length > 0 && <span>{state.files.join(", ")}</span>}
              </div>
            </>
          ) : <p className="empty">The answer shows up here once an agent has written it.</p>}
        </div>
      )}
    </aside>
  );
}
