import { useEffect, useRef, type RefObject } from "react";
import { Store, type Agent } from "../run/store";
import { AGENT_ABOUT, MAIN_PARTS, PARTS } from "../run/words";
import type { Pin, Rider, Stage } from "../scene/stage";
import type { PartId } from "../scene/world";
import { tone } from "./Panel";

type Props = {
  stage: RefObject<Stage | null>; agents: Agent[]; on: boolean; apart: boolean; picked: PartId | null;
  pick: (id: PartId | null) => void; journal: number; files: number; dead: boolean; quiet: boolean;
};

/** Name plates pinned to the 3D parts. Moved by hand each frame, so React stays out of the way. */
export function Labels({ stage, agents, on, apart, picked, pick, journal, files, dead, quiet }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const live = useRef({ on, apart, picked, quiet });
  live.current = { on, apart, picked, quiet };
  const riders = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const s = stage.current;
    if (!s || !host.current) return;
    const box = host.current;
    let frame = 0, blocks: number[][] = [];
    s.onPins = (pins: Pin[]) => {
      const { on, apart, picked, quiet } = live.current;
      // Name plates stay out from under the rest of the page.
      if (frame++ % 20 === 0) blocks = [...document.querySelectorAll(".legend, .panel, .console, .intro, .tour, nav")]
        .map((b) => b.getBoundingClientRect()).map((r) => [r.left, r.top, r.right, r.bottom]);
      const taken = [...blocks];
      const narrow = innerWidth < 820;
      const rank = (p: Pin): number => (p.id === picked ? -100 : 0) + (p.id.startsWith("agent") ? 0 : 6) + p.near * 0.2
        + (box.querySelector(`[data-id="${p.id}"]`)?.classList.contains("dead") ? 4 : 0); // whoever survived is named first
      for (const pin of [...pins].sort((a, b) => rank(a) - rank(b))) {
        const el = box.querySelector<HTMLElement>(`[data-id="${pin.id}"]`);
        if (!el) continue;
        const main = MAIN_PARTS.has(pin.id) || pin.id.startsWith("agent");
        let show = pin.shown && !quiet && (pin.id === picked || (on && (main || apart || pin.near < 11)));
        if (show && narrow && !pin.id.startsWith("agent") && pin.id !== picked && pin.id !== "journal" && pin.id !== "model") show = false;
        const w = el.offsetWidth, h = el.offsetHeight;
        let y = pin.y - h - 16;
        const x = Math.max(8, Math.min(innerWidth - w - 8, pin.x - w / 2));
        if (show) {
          let tries = 0;
          const hit = (): number[] | undefined => taken.find((t) => x < t[2] + 6 && x + w > t[0] - 6 && y < t[3] + 4 && y + h > t[1] - 4);
          for (let t = hit(); t && tries < 7; t = hit(), tries++) y = t[1] - h - 5;
          // No room above: a living agent's label may slide down onto its sphere. A dead one just goes.
          if ((hit() || y < 60) && pin.id.startsWith("agent") && !el.classList.contains("dead")) {
            y = Math.max(60, pin.y - h - 16); tries = 0;
            for (let t = hit(); t && tries < 4; t = hit(), tries++) y = t[3] + 5;
            if (y > pin.y + 24) y = 0;
          }
          if (hit() || y < 60 || pin.y - y - h > 130) show = pin.id === picked;
          if (show) taken.push([x, y, x + w, y + h]);
        }
        el.classList.toggle("shown", show);
        if (show) {
          el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`;
          el.style.setProperty("--drop", `${Math.max(0, pin.y - y - h).toFixed(0)}px`);
          el.style.setProperty("--mid", `${(pin.x - x).toFixed(0)}px`);
        }
      }
    };
    s.onPick = (id) => pick(id);
    const slips = [...riders.current!.children] as HTMLElement[];
    s.onTags = (tags: Rider[]) => slips.forEach((el, i) => {
      const t = live.current.on ? tags[i] : undefined;
      el.style.opacity = t ? t.fade.toFixed(2) : "0";
      if (!t) return;
      if (el.textContent !== t.text) el.textContent = t.text;
      el.className = `slip ${t.tone}`;
      el.style.transform = `translate3d(${(t.x + 13).toFixed(1)}px,${(t.y - 24).toFixed(1)}px,0)`;
    });
    return () => { s.onPins = () => {}; s.onTags = () => {}; s.onPick = () => {}; };
  }, [stage, pick]);

  const note: Record<string, string> = {
    journal: journal ? `${journal} steps saved` : "", files: files ? `${files} ${files === 1 ? "file" : "files"}` : "",
    kernel: dead ? "stopped" : "",
  };

  return (
    <div className="labels" ref={host}>
      {Object.entries(PARTS).map(([id, p]) => (
        <button key={id} data-id={id} className={`tag ${id} ${picked === id ? "open" : ""}`} onClick={() => pick(id as PartId)}>
          <b>{p.name}</b>{note[id] && <span>{note[id]}</span>}
          {picked === id && <em>{p.about}</em>}
        </button>
      ))}
      {agents.map((a) => {
        const id = `agent-${a.pid}`;
        return (
          <button key={id} data-id={id} className={`tag agent ${tone(a, dead)} ${picked === id ? "open" : ""}`}
            onClick={() => pick(id as PartId)}>
            <b>{a.name}</b><span>{Store.doing(a, agents)}</span>
            {picked === id && <em>{AGENT_ABOUT}</em>}
          </button>
        );
      })}
      <div ref={riders} aria-hidden>{Array.from({ length: 7 }, (_, i) => <div key={i} className="slip" />)}</div>
    </div>
  );
}
