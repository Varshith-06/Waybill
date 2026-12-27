import type { State, Store } from "../run/store";
import { ModelPicker } from "./Composer";

function Count({ n, label, tone, title }: { n: string | number; label: string; tone?: string; title: string }) {
  return <div className={`count ${tone ?? ""}`} title={title}><b>{n}</b><span>{label}</span></div>;
}

export function Console({ state, store, showOutput }: { state: State; store: Store; showOutput: () => void }) {
  const { phase } = state;
  const dead = phase === "stopped", busy = phase === "starting" || phase === "resuming";
  const own = state.model.provider !== "offline";
  const needsKey = dead && own && !state.model.key.trim();
  return (
    <section className={`console ${phase} ${phase === "finished" && state.problem ? "stopped" : ""}`} aria-label="Run controls">
      <div className="story">
        <p className="prompt" title={state.prompt}>{state.prompt}</p>
        <p className="line" aria-live="polite" key={state.line}>{state.line}</p>
        {dead && (
          <p className="facts">
            {state.why === "stop" && state.killed > 0 && <span className="bad">{state.killed} processes killed</span>}
            <span className="good">{state.entries.length} steps safe in the journal</span>
            {state.files.length > 0 && <span className="good">{state.files.length} {state.files.length === 1 ? "file" : "files"} on disk</span>}
            {state.flying > 0 && <span className="blue">{state.flying} {state.flying === 1 ? "courier" : "couriers"} still out</span>}
          </p>
        )}
        {state.approval && (
          <div className="approval">
            <span>{state.approval.reason || `It needs a ${state.approval.role} to agree.`}</span>
            <button onClick={() => store.approve()}>Approve</button>
          </div>
        )}
        {needsKey && <div className="rekey"><ModelPicker model={state.model} set={(m) => store.setModel(m)} /></div>}
        {state.problem && <p className="problem" role="alert">{state.problem}</p>}
      </div>
      <div className="counts">
        <Count n={state.asked} label="model calls made" title="Questions that went out to the AI model" />
        <Count n={state.reused} label="answers reused" tone="good" title="Answers read back from the journal after a crash, instead of being asked for again" />
        {own ? <Count n={`$${state.spent.toFixed(4)}`} label="spent" title="Priced from the tokens the provider reported" />
          : <Count n={state.twice} label="calls repeated" tone={state.twice ? "bad" : ""} title="Model calls that had to be sent a second time. Stop and Resume don't cause one. Closing the tab can, if you come back on a different server while a call was still in the air." />}
      </div>
      {phase === "finished" ? (
        <div className="ends">
          {state.answer && <button className="solid" onClick={showOutput}>Read the answer</button>}
          <button className={state.answer ? "ghost" : "solid"} onClick={() => store.clear()}>New prompt</button>
        </div>
      ) : (
        <div className="estop">
          <button className={dead ? "mush resume" : "mush"} disabled={busy || needsKey} onClick={() => (dead ? store.resume() : store.crash())}
            aria-label={dead ? "Resume the run" : "Stop: kill every process now"}>
            <span>{dead ? "Resume" : busy ? "Wait" : "Stop"}</span>
          </button>
          <small>{dead ? "Carries on from the journal" : busy ? "One moment" : state.entries.length > 9 && !state.crashes ? "Go on. Press it." : "Kills every process, any time"}</small>
          {dead && <button className="link" onClick={() => store.clear()}>Start over</button>}
        </div>
      )}
    </section>
  );
}
