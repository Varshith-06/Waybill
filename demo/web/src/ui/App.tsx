import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Store } from "../run/store";
import { TOUR } from "../run/words";
import type { PartId } from "../scene/world";
import { Stage } from "../scene/stage";
import { Composer } from "./Composer";
import { Console } from "./Console";
import { Labels } from "./Labels";
import { Panel, type Tab } from "./Panel";

const KEY = [["ask", "An agent asking"], ["model", "Out to the AI model"], ["saved", "Saved, or read back"], ["signal", "One agent signalling another"]];

export function App() {
  const store = useMemo(() => new Store(), []);
  const state = useSyncExternalStore(store.subscribe, store.snapshot);
  const host = useRef<HTMLDivElement>(null);
  const stage = useRef<Stage | null>(null);
  const [up, setUp] = useState(false);
  const [flat, setFlat] = useState(false);
  const [labels, setLabels] = useState(true);
  const [apart, setApart] = useState(false);
  const [picked, setPicked] = useState<PartId | null>(null);
  const [tab, setTab] = useState<Tab>("agents");
  const [panel, setPanel] = useState(() => innerWidth > 1100);
  const [tour, setTour] = useState(-1);
  const { phase } = state;
  const idle = phase === "idle";

  useEffect(() => {
    let s: Stage;
    try { s = new Stage(host.current!); } catch { setFlat(true); return; }
    stage.current = s;
    if (import.meta.env.DEV) Object.assign(window, { stage: s, store });
    const off = store.listen((m) => {
      const w = s.world;
      if (m.kind === "reset") w.reset();
      else if (m.kind === "rest") w.rest();
      else if (m.kind === "trace") m.events.forEach((e) => w.apply(e));
      else if (m.kind === "crash") { w.crash(); w.settle(m.entries, m.files, m.facts); }
      else if (m.kind === "home") w.courierHome(m.key);
      else w.sleep(m.agents.map((a, i) => ({ pid: a.pid, parent: a.parent ?? (i ? m.agents[0].pid : null), state: a.state,
        makes: a.makes, needs: a.needs ?? [] })), m.entries, m.files, m.facts);
    });
    setUp(true);
    return () => { off(); s.dispose(); stage.current = null; };
  }, [store]);

  // Panels sit over the picture, so the scene moves over to stay in view.
  const seated = !idle && panel;
  useEffect(() => {
    const fit = (): void => {
      const wide = innerWidth > 1100, talking = idle && tour < 0;
      const under = innerHeight - (document.querySelector(".intro, .console, .tour")?.getBoundingClientRect().top ?? innerHeight);
      stage.current?.inset({ top: 56, left: talking && wide ? Math.min(560, innerWidth * 0.4) : 0,
        right: seated && wide ? 400 : 0, bottom: wide ? (idle ? 0 : 180) : under });
    };
    fit();
    addEventListener("resize", fit);
    return () => removeEventListener("resize", fit);
  }, [idle, seated, up, tour]);

  useEffect(() => { if (phase === "starting") { setTour(-1); setPicked(null); setTab("agents"); stage.current?.home(); } }, [phase]);
  useEffect(() => { if (phase === "finished" && state.answer) { setTab("output"); if (innerWidth > 1100) setPanel(true); } }, [phase, state.answer]);
  useEffect(() => { stage.current?.takeApart(apart); }, [apart, up]);

  const pick = useCallback((id: PartId | null) => {
    setPicked((was) => (was === id ? null : id));
    if (id) stage.current?.visit(id);
  }, []);
  const go = (n: number): void => {
    if (n < 0 || n >= TOUR.length) { setTour(-1); stage.current?.home(); return; }
    setTour(n); setPicked(null);
    stage.current?.visit(TOUR[n].part);
  };
  const home = (): void => { setPicked(null); setTour(-1); stage.current?.home(); };

  return (
    <div className={`app ${phase} ${tour >= 0 ? "touring" : ""} ${seated ? "with-panel" : ""}`}>
      <div className="view" ref={host} aria-hidden />
      {flat && <p className="flat">This browser can't draw the 3D scene (WebGL is off), but everything else still works.</p>}
      {up && <Labels stage={stage} agents={state.agents} on={labels} apart={apart} picked={picked} pick={pick}
        journal={state.entries.length} files={state.files.length} dead={phase === "stopped"} quiet={idle && tour < 0 && innerWidth < 820} />}

      <header>
        <button className="mark" onClick={home}>Waybill</button>
        <nav>
          <button aria-pressed={apart} onClick={() => setApart(!apart)}>{apart ? "Close it up" : "Look inside"}</button>
          <button aria-pressed={labels} onClick={() => setLabels(!labels)}>Labels</button>
          <button onClick={home}>Reset view</button>
          {!idle && <button aria-pressed={panel} onClick={() => setPanel(!panel)}>Details</button>}
          <a href="https://github.com/Varshith-06/Waybill" target="_blank" rel="noreferrer">Source</a>
        </nav>
      </header>

      {idle && tour < 0 && (
        <main className="intro">
          <h1>Watch AI agents work.<br />Then pull the plug.</h1>
          <p>Waybill runs AI agents the way a computer runs programs. Each sphere is an agent, and every light on a wire is something really happening on a server. Stop kills all of it. Resume carries on from the same step.</p>
          {state.saved && (
            <div className="left">
              <p><b>You left a run unfinished.</b> “{state.saved.prompt}”</p>
              <button className="solid" onClick={() => store.reopen()}>Pick it up</button>
              <button className="ghost" onClick={() => store.discard()}>Discard</button>
            </div>
          )}
          <Composer store={store} state={state} />
          <button className="link" onClick={() => go(0)}>New here? See how it works in five steps</button>
        </main>
      )}

      {tour >= 0 && (
        <section className="tour" aria-live="polite">
          <h2>{TOUR[tour].title}</h2>
          <p>{TOUR[tour].text}</p>
          <div>
            <span>{tour + 1} of {TOUR.length}</span>
            {tour > 0 && <button className="ghost" onClick={() => go(tour - 1)}>Back</button>}
            <button className="solid" onClick={() => go(tour + 1)}>{tour === TOUR.length - 1 ? "Try it" : "Next"}</button>
          </div>
        </section>
      )}

      {!idle && <Console state={state} store={store} showOutput={() => { setTab("output"); setPanel(true); }} />}
      {seated && <Panel state={state} tab={tab} setTab={setTab} close={() => setPanel(false)} />}
      {!idle && (
        <ul className="legend">
          {KEY.map(([id, text]) => <li key={id}><i className={`l-${id}`} aria-hidden />{text}</li>)}
        </ul>
      )}
      <p className="how">Drag to turn. Right-drag to pan. Scroll to zoom. WASD to move.</p>
    </div>
  );
}
