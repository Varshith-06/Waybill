import { useState } from "react";
import type { Model, Store, State } from "../run/store";
import { EXAMPLES, PROVIDERS } from "../run/words";

/** Offline or your own key. Used both to start a run and to resume one. */
export function ModelPicker({ model, set }: { model: Model; set: (m: Model) => void }) {
  const own = model.provider !== "offline";
  const spec = PROVIDERS.find((p) => p.id === model.provider);
  return (
    <div className="picker">
      <div className="switch" role="radiogroup" aria-label="Which AI model to use">
        <button role="radio" aria-checked={!own} onClick={() => set({ provider: "offline", key: "", model: "" })}>Offline model</button>
        <button role="radio" aria-checked={own} onClick={() => own || set({ provider: "groq", key: "", model: "" })}>My API key</button>
      </div>
      {!own && <p className="fine">Free, no key. It follows a script: it has real answers for the three examples and a template for anything else. Everything around it is real.</p>}
      {own && (
        <>
          <div className="fields">
            <label>Provider
              <select value={model.provider} onChange={(e) => set({ provider: e.target.value, key: "", model: "" })}>
                {PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            <label className="wide">API key
              <input type="password" autoComplete="off" spellCheck={false} placeholder={spec?.hint} value={model.key}
                onChange={(e) => set({ ...model, key: e.target.value })} />
            </label>
            <label>Model
              <input type="text" autoComplete="off" spellCheck={false} placeholder={spec?.model} value={model.model}
                onChange={(e) => set({ ...model, model: e.target.value })} />
            </label>
          </div>
          <p className="fine">Your key goes to this demo's server for the length of the run and on to {spec?.name}. It isn't stored or logged.{" "}
            {model.model.trim() && model.model.trim() !== spec?.model
              ? "This demo doesn't know that model's price, so its spending cap can't apply."
              : "A run stops itself at $0.50."}</p>
        </>
      )}
    </div>
  );
}

export function Composer({ store, state }: { store: Store; state: State }) {
  const [text, setText] = useState("");
  const { model } = state;
  const ready = text.trim() && (model.provider === "offline" || model.key.trim());
  const send = (prompt: string): void => { if (prompt.trim()) store.start(prompt); };
  return (
    <form className="composer" onSubmit={(e) => { e.preventDefault(); if (ready) send(text); }}>
      <div className="ask">
        <textarea rows={2} maxLength={600} value={text} placeholder="Give the agents something to work on" aria-label="Prompt"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (ready) send(text); } }} />
        <button className="go" disabled={!ready}>Run it</button>
      </div>
      <div className="examples">
        <span>Try one</span>
        {EXAMPLES.map((e) => <button type="button" key={e} onClick={() => setText(e)}>{e}</button>)}
      </div>
      <ModelPicker model={model} set={(m) => store.setModel(m)} />
      {state.problem && <p className="problem" role="alert">{state.problem}</p>}
    </form>
  );
}
