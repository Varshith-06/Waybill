import type { ReactNode } from "react";

/** Model output as React elements. Raw HTML in it stays text, and links are left as text too. */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*)/g).map((part, i) => {
    if (part.startsWith("**") && part.length > 4) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.length > 2) return <code key={i}>{part.slice(1, -1)}</code>;
    if (part.startsWith("*") && part.length > 2) return <em key={i}>{part.slice(1, -1)}</em>;
    return part;
  });
}

const cells = (row: string): string[] => row.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r/g, "").split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i], key = i;
    if (!line.trim()) { i++; continue; }
    if (line.startsWith("```")) {
      const from = ++i;
      while (i < lines.length && !lines[i].startsWith("```")) i++;
      out.push(<pre key={key}><code>{lines.slice(from, i).join("\n")}</code></pre>);
      i++; continue;
    }
    const head = /^(#{1,6})\s+(.*)/.exec(line);
    if (head) {
      const Tag = (["h3", "h4", "h5"] as const)[Math.min(head[1].length, 3) - 1];
      out.push(<Tag key={key}>{inline(head[2])}</Tag>);
      i++; continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(<hr key={key} />); i++; continue; }
    if (line.includes("|") && /^[\s|:-]+$/.test(lines[i + 1] ?? "") && (lines[i + 1] ?? "").includes("-")) {
      const top = cells(line), rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes("|")) rows.push(cells(lines[i++]));
      out.push(<div className="scroll" key={key}><table><thead><tr>{top.map((c, n) => <th key={n}>{inline(c)}</th>)}</tr></thead>
        <tbody>{rows.map((r, n) => <tr key={n}>{r.map((c, m) => <td key={m}>{inline(c)}</td>)}</tr>)}</tbody></table></div>);
      continue;
    }
    const bullet = /^\s*([-*+]|\d+[.)])\s+/;
    if (bullet.test(line)) {
      const numbered = /^\s*\d/.test(line), items: ReactNode[] = [];
      while (i < lines.length && (bullet.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        const body = lines[i].replace(bullet, ""), box = /^\[([ xX])\]\s+/.exec(body);
        items.push(<li key={i} className={box ? "check" : undefined}>
          {box && <i className={box[1] === " " ? "box" : "box on"} aria-hidden />}{inline(box ? body.slice(box[0].length) : body.trim())}</li>);
        i++;
      }
      out.push(numbered ? <ol key={key}>{items}</ol> : <ul key={key}>{items}</ul>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|```|\s*([-*+]|\d+[.)])\s)/.test(lines[i])) para.push(lines[i++]);
    if (!para.length) para.push(lines[i++]);
    out.push(<p key={key}>{inline(para.join(" ").replace(/^>\s?/, ""))}</p>);
  }
  return <div className="md">{out}</div>;
}
